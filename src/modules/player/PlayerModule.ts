import * as THREE from 'three';
import type { GameContext, GameModule } from '../../core/Module';
import { angleDelta, clamp, damp } from '../../core/math';
import { Tokens, type NeedsService, type PlayerAnim, type PlayerService, type WorldService } from '../../services';
import { sharedUniforms } from '../../world/materials';
import type { CharacterBody } from '../../world/Physics';
import { PlayerModel } from './PlayerModel';

interface PlayerSave {
  x: number;
  y: number;
  z: number;
  yaw: number;
  camYaw: number;
  respawn: { x: number; z: number };
}

/** Third-person character controller and orbit camera. */
export class PlayerModule implements GameModule, PlayerService {
  readonly id = 'player';
  readonly position = new THREE.Vector3();
  readonly forward = new THREE.Vector3(0, 0, 1);
  yaw = 0;
  swimming = false;
  busy = false;
  respawnPoint = { x: 0, z: 0 };

  private ctx!: GameContext;
  private world!: WorldService;
  private needs?: NeedsService;
  private model = new PlayerModel();
  private body!: CharacterBody;
  private velY = 0;
  private grounded = true;
  private speed = 0;
  private anim: PlayerAnim = 'idle';

  private camYaw = 0;
  private camPitch = 0.32;
  private camDist = 8;
  private camTarget = new THREE.Vector3();
  private loaded = false;

  init(ctx: GameContext): void {
    this.ctx = ctx;
    this.world = ctx.services.get(Tokens.world);
    this.camDist = ctx.config.camera.distance;
    const p = ctx.config.player;
    this.body = this.world.physics.createCharacter({ radius: p.radius, height: p.height, stepHeight: p.stepHeight, maxSlopeDeg: p.maxSlopeDeg });
    ctx.scene.add(this.model.group);
    const { spawn } = this.world.island;
    this.respawnPoint = { x: spawn.x, z: spawn.z };
    ctx.services.provide(Tokens.player, this);
  }

  load(data: unknown): void {
    const d = data as PlayerSave | undefined;
    if (!d || !Number.isFinite(d.x)) return;
    this.position.set(d.x, d.y, d.z);
    this.yaw = d.yaw;
    this.camYaw = d.camYaw;
    this.respawnPoint = d.respawn ?? this.respawnPoint;
    this.loaded = true;
  }

  start(ctx: GameContext): void {
    this.needs = ctx.services.get(Tokens.needs);
    if (!this.loaded) {
      const { spawn } = this.world.island;
      this.teleport(spawn.x, spawn.z, spawn.yaw);
      // Camera behind the player, looking inland.
      this.camYaw = spawn.yaw + Math.PI;
    } else {
      this.body.teleport(this.position.x, this.position.y, this.position.z);
    }
    this.camTarget.copy(this.position).add(new THREE.Vector3(0, 1.5, 0));
    this.placeCamera(1);
  }

  save(): PlayerSave {
    return { x: this.position.x, y: this.position.y, z: this.position.z, yaw: this.yaw, camYaw: this.camYaw, respawn: this.respawnPoint };
  }

  setAnim(anim: PlayerAnim): void {
    this.anim = anim;
  }

  teleport(x: number, z: number, yaw?: number): void {
    const ground = this.world.physics.groundHeight(x, z);
    this.position.set(x, Math.max(ground, this.world.surfaceAt(x, z) - this.ctx.config.player.swimDepth), z);
    this.body.teleport(this.position.x, this.position.y, this.position.z);
    this.velY = 0;
    if (yaw !== undefined) this.yaw = yaw;
  }

  setRespawn(x: number, z: number): void {
    this.respawnPoint = { x, z };
    this.ctx.events.emit('player:respawnSet', { x, z });
  }

  update(dt: number): void {
    const { input, config } = this.ctx;
    const cfg = config.player;
    const physics = this.world.physics;

    // --- Desired direction, relative to the camera.
    let mx = 0;
    let mz = 0;
    if (!this.busy) {
      if (input.isDown('forward')) mz += 1;
      if (input.isDown('back')) mz -= 1;
      if (input.isDown('left')) mx -= 1;
      if (input.isDown('right')) mx += 1;
    }
    const fx = -Math.sin(this.camYaw);
    const fz = -Math.cos(this.camYaw);
    let dx = fx * mz - fz * mx;
    let dz = fz * mz + fx * mx;
    const len = Math.hypot(dx, dz);
    if (len > 0) {
      dx /= len;
      dz /= len;
    }

    // --- Water: the surface moves with tide and waves.
    const feet = this.position;
    const terrainY = physics.terrain(feet.x, feet.z);
    const surface = this.world.surfaceAt(feet.x, feet.z);
    const depth = surface - Math.max(terrainY, feet.y);
    this.swimming = surface - terrainY > cfg.swimDepth && feet.y <= surface - cfg.swimDepth + 0.3;

    let speed: number = cfg.walkSpeed;
    if (this.swimming) speed = cfg.swimSpeed;
    else {
      if (depth > cfg.wadeDepth) speed *= cfg.wadeSlowdown;
      if (len > 0 && input.isDown('sprint') && this.needs?.useStamina(config.needs.staminaDrainPerSecond * dt)) speed = cfg.sprintSpeed;
    }
    const target = len > 0 ? speed : 0;
    this.speed += (target - this.speed) * damp(10, dt);
    let hx = len > 0 ? dx * this.speed * dt : 0;
    let hz = len > 0 ? dz * this.speed * dt : 0;

    // Stay inside the world.
    const r = Math.hypot(feet.x + hx, feet.z + hz);
    if (r > config.world.boundsRadius) {
      hx = 0;
      hz = 0;
    }

    // --- Move with the physics engine's character controller.
    if (this.swimming) {
      // Float at the surface and ride the waves.
      const floatY = surface - cfg.swimDepth;
      this.velY = 0;
      this.body.move(hx, (floatY - feet.y) * Math.min(1, damp(5, dt) * 1.5), hz, false);
      this.grounded = true;
    } else {
      if (this.grounded && !this.busy && input.wasPressed('jump')) {
        this.velY = cfg.jumpSpeed;
        this.grounded = false;
      }
      this.velY -= cfg.gravity * dt;
      const dy = this.velY * dt;
      const moved = this.body.move(hx, dy, hz, this.velY <= 0);
      this.grounded = this.body.grounded;
      if (this.grounded && this.velY < 0) this.velY = 0;
      // Bumped a ceiling (e.g. jumping under a roof).
      if (this.velY > 0 && moved.y < dy * 0.5) this.velY = 0;
    }
    this.position.copy(this.body.feet);

    // --- Facing.
    if (len > 0) {
      const want = Math.atan2(dx, dz);
      this.yaw += angleDelta(this.yaw, want) * damp(12, dt);
    }
    this.forward.set(Math.sin(this.yaw), 0, Math.cos(this.yaw));

    this.model.group.position.copy(this.position);
    this.model.group.rotation.y = this.yaw;
    this.model.animate(dt, {
      speed: this.speed,
      swimming: this.swimming,
      grounded: this.grounded,
      anim: this.busy ? this.anim : 'idle',
    });
  }

  lateUpdate(dt: number): void {
    const { input, config } = this.ctx;
    const c = config.camera;
    this.camYaw -= input.dragDX * c.sensitivity;
    this.camPitch = clamp(this.camPitch + input.dragDY * c.sensitivity, c.minPitch, c.maxPitch);
    if (input.wheel) this.camDist = clamp(this.camDist * Math.pow(1.12, input.wheel), c.minDistance, c.maxDistance);
    this.placeCamera(damp(10, dt));
  }

  private placeCamera(follow: number) {
    const cam = this.ctx.camera;
    const physics = this.world.physics;
    const goal = this.position.clone().add(new THREE.Vector3(0, 1.5, 0));
    this.camTarget.lerp(goal, follow);

    const dir = new THREE.Vector3(
      Math.sin(this.camYaw) * Math.cos(this.camPitch),
      Math.sin(this.camPitch),
      Math.cos(this.camYaw) * Math.cos(this.camPitch),
    );
    // Pull the camera in if a hill is between it and the player.
    let dist = this.camDist;
    for (let i = 1; i <= 10; i++) {
      const t = (i / 10) * this.camDist;
      const p = this.camTarget.clone().addScaledVector(dir, t);
      if (p.y < physics.terrain(p.x, p.z) + 0.35) {
        dist = Math.max(1.5, t - 0.6);
        break;
      }
    }
    const pos = this.camTarget.clone().addScaledVector(dir, dist);
    const minY = Math.max(physics.terrain(pos.x, pos.z) + 0.4, this.world.surfaceAt(pos.x, pos.z) + 0.35);
    if (pos.y < minY) pos.y = minY;
    cam.position.copy(pos);
    cam.lookAt(this.camTarget);
    sharedUniforms.uOccluderTarget.value.copy(this.position).y += 1.1;
  }
}
