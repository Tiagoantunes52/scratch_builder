import * as THREE from 'three';
import { smoothstep } from '../../core/math';
import { createRng } from '../../core/rng';
import type { GameContext, GameModule } from '../../core/Module';
import { Tokens, type TimeService, type WeatherService } from '../../services';
import { sharedUniforms } from '../../world/materials';
import { merge, paintSmooth, triangles } from '../../world/models/util';

interface Gull {
  /** Circles inside its flock: radius, height, speed (rad/s, signed), phase. */
  radius: number;
  height: number;
  speed: number;
  phase: number;
  scale: number;
}

interface Flock {
  angle: number;
  distance: number;
  gulls: Gull[];
}

const FLOCKS = 4;
const GULLS = 4;

/** A gliding gull, nose at +z, wings along x. The shader bends the wings. */
function gullGeometry(): THREE.BufferGeometry {
  const white = new THREE.Color('#f2f2ee');
  const grey = new THREE.Color('#9aa3aa');
  const black = new THREE.Color('#26282b');
  const body = new THREE.SphereGeometry(1, 10, 8).scale(0.05, 0.047, 0.2);
  const parts = [paintSmooth(body, (p, out) => out.copy(p.z > 0.18 ? new THREE.Color('#e0a83a') : white))];
  for (const s of [-1, 1]) {
    // Root, wrist and tip: the wing sweeps back from the wrist.
    const rows: Array<[number, number, number]> = [
      [0.03, 0.11, -0.09],
      [0.32, 0.17, -0.03],
      [0.56, 0.1, -0.05],
      [0.78, -0.06, -0.12],
    ];
    const pos: number[] = [];
    for (let i = 0; i < rows.length - 1; i++) {
      const [x0, f0, b0] = rows[i];
      const [x1, f1, b1] = rows[i + 1];
      pos.push(s * x0, 0.03, f0, s * x1, 0.03, f1, s * x0, 0.03, b0, s * x1, 0.03, f1, s * x1, 0.03, b1, s * x0, 0.03, b0);
    }
    parts.push(paintSmooth(triangles(pos), (p, out) => out.copy(grey).lerp(black, smoothstep(0.55, 0.68, Math.abs(p.x)))));
  }
  parts.push(paintSmooth(triangles([-0.04, 0.01, -0.18, 0.04, 0.01, -0.18, -0.08, 0.01, -0.34, 0.04, 0.01, -0.18, 0.08, 0.01, -0.34, -0.08, 0.01, -0.34]), (_p, out) => out.copy(white)));
  return merge(parts);
}

/** Seagulls circling along the coast by day. Scenery only. */
export class BirdsModule implements GameModule {
  readonly id = 'birds';
  private time!: TimeService;
  private weather?: WeatherService;
  private mesh!: THREE.InstancedMesh;
  private flap!: THREE.InstancedBufferAttribute;
  private flocks: Flock[] = [];
  private elapsed = 0;

  init(ctx: GameContext): void {
    this.time = ctx.services.get(Tokens.time);
    this.weather = ctx.services.tryGet(Tokens.weather);
    const rng = createRng(ctx.state.seed ^ 0x6011);
    this.flocks = Array.from({ length: FLOCKS }, (_, f) => ({
      angle: ((f + rng() * 0.6) / FLOCKS) * Math.PI * 2,
      distance: ctx.config.world.islandRadius * (0.85 + rng() * 0.35),
      gulls: Array.from({ length: GULLS }, () => ({
        radius: 7 + rng() * 14,
        height: 13 + rng() * 14,
        speed: (0.32 + rng() * 0.2) * (f % 2 ? 1 : -1),
        phase: rng() * Math.PI * 2,
        scale: 0.95 + rng() * 0.3,
      })),
    }));

    const geometry = gullGeometry();
    // x: how far the wings beat (0 glides), y: phase.
    this.flap = new THREE.InstancedBufferAttribute(new Float32Array(FLOCKS * GULLS * 2), 2);
    geometry.setAttribute('aFlap', this.flap);
    const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, side: THREE.DoubleSide });
    material.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = sharedUniforms.uTime;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute vec2 aFlap;\nuniform float uTime;')
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          float span = max(abs(position.x) - 0.04, 0.0);
          // Held in a shallow V when gliding; the tips lag behind the beat.
          float beat = sin(uTime * 11.0 + aFlap.y - span * 2.2) * aFlap.x;
          transformed.y += span * (0.16 + beat * 0.75) - span * span * 0.28;
          transformed.x *= 1.0 - abs(beat) * 0.12 * step(0.04, abs(position.x));`,
        );
    };
    material.customProgramCacheKey = () => 'gull';
    this.mesh = new THREE.InstancedMesh(geometry, material, FLOCKS * GULLS);
    this.mesh.frustumCulled = false;
    this.mesh.name = 'birds';
    ctx.scene.add(this.mesh);
  }

  update(dt: number): void {
    this.elapsed += dt;
    const h = this.time.hours;
    // They come out at first light and settle at dusk, or when it rains.
    const awake = smoothstep(5.4, 6.4, h) * (1 - smoothstep(18.6, 19.4, h)) * (1 - smoothstep(0.1, 0.4, this.weather?.rain ?? 0));
    this.mesh.visible = awake > 0;
    if (!this.mesh.visible) return;
    const t = this.elapsed;
    const m = new THREE.Matrix4();
    const p = new THREE.Vector3();
    const q = new THREE.Quaternion();
    const e = new THREE.Euler(0, 0, 0, 'YXZ');
    let i = 0;
    for (const f of this.flocks) {
      const drift = f.angle + t * 0.012;
      const cx = Math.cos(drift) * f.distance;
      const cz = Math.sin(drift) * f.distance;
      for (const g of f.gulls) {
        const a = g.phase + t * g.speed;
        const r = g.radius * (1 + 0.15 * Math.sin(t * 0.21 + g.phase));
        const climb = Math.sin(t * 0.17 + g.phase * 3);
        p.set(cx + Math.cos(a) * r, g.height * (0.6 + 0.4 * awake) + climb * 3, cz + Math.sin(a) * r);
        const turn = Math.sign(g.speed);
        e.set(-0.1 * Math.cos(t * 0.17 + g.phase * 3), Math.atan2(-Math.sin(a) * turn, Math.cos(a) * turn), 0.38 * turn);
        m.compose(p, q.setFromEuler(e), new THREE.Vector3().setScalar(g.scale * awake));
        this.mesh.setMatrixAt(i, m);
        // Beat in short bursts, mostly while climbing.
        const burst = smoothstep(0.35, 0.75, Math.sin(t * 0.43 + g.phase * 5) * 0.6 + climb * 0.4);
        this.flap.setXY(i, burst, g.phase * 7);
        i++;
      }
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    this.flap.needsUpdate = true;
  }
}
