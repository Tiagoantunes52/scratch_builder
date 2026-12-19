import * as THREE from 'three';
import type { GameContext, GameModule } from '../../core/Module';
import { Tokens, type PlayerService } from '../../services';
import { distribution, type Distribution } from './stats';

export interface BenchmarkResult {
  gpu: string;
  quality: string;
  /** Canvas size in real pixels. Only compare runs where this matches. */
  resolution: string;
  seconds: number;
  frames: number;
  /** Render time including the GPU, ms. This is the number to compare. */
  render: Distribution;
  /** CPU part of it: issuing draw commands, ms. */
  submit: Distribution;
  /** Time between frames, ms. Never below the display's refresh interval. */
  interval: Distribution;
  drawCalls: number;
  triangles: number;
}

declare global {
  interface Window {
    /** The last finished benchmark run (see `?perf`). */
    __benchmark?: BenchmarkResult;
  }
}

/** Shaders compile and textures upload in the first seconds; don't count those. */
const WARM_UP_SECONDS = 3;
const ORBIT_RADIUS = 46;
const ORBIT_HEIGHT = 30;

/**
 * `?perf`: one camera orbit around the player, then a report. Goes right after
 * the player module, so that everything after it sees the orbiting camera.
 */
export class BenchmarkModule implements GameModule {
  readonly id = 'benchmark';
  private ctx!: GameContext;
  private player!: PlayerService;
  private panel!: HTMLPreElement;
  private readonly focus = new THREE.Vector3();
  private warmUp = 0;
  private elapsed = 0;
  private lastFrame = 0;
  private lastPanelUpdate = 0;
  private done = false;
  private readonly samples = { render: [] as number[], submit: [] as number[], interval: [] as number[], calls: [] as number[], triangles: [] as number[] };

  constructor(private readonly seconds = 90) {}

  init(ctx: GameContext): void {
    this.ctx = ctx;
    ctx.pipeline.measureGpu = true;
    this.panel = document.createElement('pre');
    this.panel.className = 'render-benchmark';
    this.panel.textContent = 'Benchmark warming up…';
    ctx.uiRoot.parentElement!.appendChild(this.panel);
  }

  start(ctx: GameContext): void {
    this.player = ctx.services.get(Tokens.player);
  }

  lateUpdate(): void {
    // Real time, not the clamped game time, so slow machines fly the same path.
    const now = performance.now();
    const interval = this.lastFrame ? now - this.lastFrame : 0;
    this.lastFrame = now;
    if (this.warmUp < WARM_UP_SECONDS) this.warmUp += interval / 1000;
    else if (!this.done) {
      this.record(interval);
      this.elapsed += interval / 1000;
      if (this.elapsed >= this.seconds) this.finish();
      else if (now - this.lastPanelUpdate > 500) {
        this.lastPanelUpdate = now;
        this.show(`Benchmark ${Math.floor(this.elapsed)} / ${this.seconds} s`);
      }
    }
    this.placeCamera();
  }

  dispose(): void {
    this.panel.remove();
  }

  private placeCamera(): void {
    const angle = (this.elapsed / this.seconds) * Math.PI * 2;
    const { camera } = this.ctx;
    this.focus.copy(this.player.position);
    camera.position.set(this.focus.x + Math.cos(angle) * ORBIT_RADIUS, this.focus.y + ORBIT_HEIGHT, this.focus.z + Math.sin(angle) * ORBIT_RADIUS);
    camera.lookAt(this.focus.x, this.focus.y + 2, this.focus.z);
  }

  /** The pipeline's stats are those of the previous frame, as is `interval`. */
  private record(interval: number): void {
    const { stats } = this.ctx.pipeline;
    this.samples.interval.push(interval);
    this.samples.render.push(stats.renderMs);
    this.samples.submit.push(stats.submitMs);
    this.samples.calls.push(stats.drawCalls);
    this.samples.triangles.push(stats.triangles);
  }

  private result(): BenchmarkResult {
    const { renderer, graphics } = this.ctx;
    const gl = renderer.getContext();
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    return {
      gpu: String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER)),
      quality: graphics.level,
      resolution: `${gl.drawingBufferWidth}×${gl.drawingBufferHeight}`,
      seconds: this.seconds,
      frames: this.samples.render.length,
      render: distribution(this.samples.render),
      submit: distribution(this.samples.submit),
      interval: distribution(this.samples.interval),
      drawCalls: distribution(this.samples.calls).p50,
      triangles: distribution(this.samples.triangles).p50,
    };
  }

  private finish(): void {
    this.done = true;
    this.elapsed = this.seconds;
    window.__benchmark = this.result();
    console.info('[benchmark]', JSON.stringify(window.__benchmark));
    this.show('Benchmark finished (copy it from __benchmark in the console)');
  }

  private show(title: string): void {
    const r = this.result();
    const line = (name: string, d: Distribution) => `${name.padEnd(12)} ${[d.p50, d.p95, d.p99].map((v) => v.toFixed(1).padStart(6)).join(' ')}`;
    this.panel.textContent = [
      title,
      `${r.gpu}`,
      `${r.resolution}, ${r.quality} quality`,
      '',
      'ms              p50    p95    p99',
      line('Render + GPU', r.render),
      line('CPU submit', r.submit),
      line('Frame gap', r.interval),
      '',
      `Draw calls ${r.drawCalls}  |  triangles ${Math.round(r.triangles).toLocaleString()}`,
    ].join('\n');
  }
}
