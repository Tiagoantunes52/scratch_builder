import * as THREE from 'three';
import { drawAsOverlay } from '../../core/layers';
import type { GameContext, GameModule } from '../../core/Module';
import { Tokens, type InteractionService, type PlayerService, type UIService } from '../../services';
import type { Interactable, InteractionProvider, WorkRequest, WorkState } from './types';

/**
 * Finds the best thing to interact with near the player, handles E/Q, and runs
 * timed "work" (gathering, crafting, drinking) with a progress bar.
 * Any module can add a provider — nodes, buildings, and later NPCs or puzzles.
 */
export class InteractionModule implements GameModule, InteractionService {
  readonly id = 'interaction';
  target: Interactable | null = null;
  work: WorkState | null = null;
  private current: WorkRequest | null = null;
  private providers = new Set<InteractionProvider>();
  private ctx!: GameContext;
  private player!: PlayerService;
  private ui!: UIService;
  private marker!: THREE.Mesh;
  private t = 0;

  init(ctx: GameContext): void {
    this.ctx = ctx;
    ctx.services.provide(Tokens.interaction, this);
    const geo = new THREE.ConeGeometry(0.13, 0.3, 4);
    geo.rotateX(Math.PI);
    this.marker = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: 0xfff3c4, transparent: true, opacity: 0.9, depthTest: false }));
    this.marker.renderOrder = 10;
    this.marker.visible = false;
    drawAsOverlay(this.marker);
    ctx.scene.add(this.marker);
  }

  start(ctx: GameContext): void {
    this.player = ctx.services.get(Tokens.player);
    this.ui = ctx.services.get(Tokens.ui);
  }

  addProvider(provider: InteractionProvider): () => void {
    this.providers.add(provider);
    return () => this.providers.delete(provider);
  }

  startWork(work: WorkRequest): boolean {
    if (this.current) return false;
    if (work.duration <= 0) {
      work.onComplete();
      return true;
    }
    this.current = work;
    this.work = { label: work.label, elapsed: 0, duration: work.duration };
    this.player.busy = true;
    this.player.setAnim(work.anim ?? 'work', work.duration);
    if (work.facing) this.player.face(work.facing.x, work.facing.z);
    return true;
  }

  cancelWork(): void {
    if (!this.current) return;
    const w = this.current;
    this.finish();
    w.onCancel?.();
  }

  private finish() {
    this.current = null;
    this.work = null;
    this.player.busy = false;
    this.player.setAnim('idle');
  }

  update(dt: number): void {
    const { input, config } = this.ctx;
    this.t += dt;

    if (this.current && this.work) {
      const moving = input.isDown('forward') || input.isDown('back') || input.isDown('left') || input.isDown('right');
      if (moving || input.wasPressed('cancel')) {
        if (input.wasPressed('cancel')) input.consume('cancel');
        this.cancelWork();
      } else {
        this.work.elapsed += dt;
        if (this.work.elapsed >= this.work.duration) {
          const w = this.current;
          this.finish();
          w.onComplete();
        }
      }
    }

    this.target = this.current ? this.target : this.pickTarget(config.player.interactRadius);
    if (this.target) {
      this.marker.visible = true;
      this.marker.position.copy(this.target.position).add(new THREE.Vector3(0, 1.4 + Math.sin(this.t * 3) * 0.08, 0));
      this.marker.rotation.y += dt * 1.5;
    } else {
      this.marker.visible = false;
    }

    if (this.current || !this.target) return;
    const index = input.wasPressed('interact') ? 0 : input.wasPressed('interactAlt') ? 1 : -1;
    const option = index >= 0 ? this.target.options[index] : undefined;
    if (!option) return;
    if (!option.available) {
      this.ui.toast(`${option.label}: ${option.reason ?? 'not possible right now'}`, 'warn');
      return;
    }
    this.startWork({
      label: `${option.label} ${this.target.title.toLowerCase()}`,
      duration: option.duration,
      anim: option.anim,
      facing: this.target.position,
      onComplete: () => option.perform(),
    });
  }

  private pickTarget(radius: number): Interactable | null {
    const origin = this.player.position;
    const forward = this.player.forward;
    let best: Interactable | null = null;
    let bestScore = Infinity;
    const to = new THREE.Vector3();
    for (const p of this.providers) {
      for (const c of p.candidates(origin, radius)) {
        to.set(c.position.x - origin.x, 0, c.position.z - origin.z);
        const dist = to.length();
        const facing = dist > 0.01 ? to.normalize().dot(forward) : 1;
        // Prefer things in front of the player, then the closest.
        const score = dist * (1.6 - 0.6 * facing);
        if (score < bestScore) {
          bestScore = score;
          best = c;
        }
      }
    }
    // Keep the same object when two are equally good, to avoid flicker.
    if (best && this.target && best.key !== this.target.key) {
      const same = [...this.providers].flatMap((p) => p.candidates(origin, radius)).find((c) => c.key === this.target!.key);
      if (same) {
        to.set(same.position.x - origin.x, 0, same.position.z - origin.z);
        const d = to.length();
        const f = d > 0.01 ? to.normalize().dot(forward) : 1;
        if (d * (1.6 - 0.6 * f) < bestScore * 1.1) return same;
      }
    }
    return best;
  }
}
