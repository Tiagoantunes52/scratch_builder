import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import type { QualitySettings } from './graphics';
import { ResolutionGovernor } from './ResolutionGovernor';

export interface FrameStats {
  /** CPU time spent issuing draw commands. */
  submitMs: number;
  /** Submission plus waiting for the GPU to finish; only when `measureGpu` is on. */
  renderMs: number;
  /** Whole frame, shadow maps and post-processing included. */
  drawCalls: number;
  triangles: number;
}

/**
 * Draws the scene into a linear HDR buffer, then tone maps it once at the end.
 *
 * Materials must not tone map themselves: with one shared step, fog, sky and
 * transparent water all blend as light does, and distant fog matches the sky.
 * (three.js skips `tonemapping_fragment` and `colorspace_fragment` by itself
 * when it draws into a buffer, so custom shaders can keep those includes.)
 */
export class RenderPipeline {
  /** Wait for the GPU every frame so `stats.renderMs` is the true cost. Benchmarks only. */
  measureGpu = false;
  readonly stats: FrameStats = { submitMs: 0, renderMs: 0, drawCalls: 0, triangles: 0 };

  private readonly composer: EffectComposer;
  private readonly output = new OutputPass();
  private readonly pixel = new Uint8Array(4);
  private readonly governor = new ResolutionGovernor();
  private quality?: QualitySettings;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.Camera,
  ) {
    // Count the whole frame: by default every pass would reset the counters.
    renderer.info.autoReset = false;
    this.composer = new EffectComposer(renderer);
    this.composer.addPass(new RenderPass(scene, camera));
    this.composer.addPass(this.output);
  }

  applyQuality(q: QualitySettings): void {
    this.quality = q;
    this.governor.reset();
    this.applyResolution();
    for (const target of [this.composer.renderTarget1, this.composer.renderTarget2]) {
      if (target.samples === q.msaaSamples) continue;
      target.samples = q.msaaSamples;
      target.dispose(); // reallocated with the new sample count on next use
    }
  }

  /** Call once per displayed frame with the real time since the last one. */
  adapt(intervalMs: number): void {
    // Benchmarks must compare like with like.
    if (!this.quality?.adaptive || this.measureGpu) return;
    if (this.governor.frame(intervalMs)) this.applyResolution();
  }

  private applyResolution(): void {
    const q = this.quality!;
    const ratio = Math.min(window.devicePixelRatio, q.maxPixelRatio) * q.renderScale * this.governor.scale;
    this.renderer.setPixelRatio(ratio);
    this.composer.setPixelRatio(ratio);
  }

  setSize(width: number, height: number): void {
    this.renderer.setSize(width, height);
    this.composer.setSize(width, height);
  }

  render(dt: number): void {
    const { info } = this.renderer;
    info.reset();
    const start = performance.now();
    this.composer.render(dt);
    this.stats.submitMs = performance.now() - start;
    if (this.measureGpu) {
      // Reading a pixel back can't finish before everything drawn so far has.
      // Unlike GPU timer queries, this works in every browser.
      const gl = this.renderer.getContext();
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, this.pixel);
      this.stats.renderMs = performance.now() - start;
    }
    this.stats.drawCalls = info.render.calls;
    this.stats.triangles = info.render.triangles;
  }

  dispose(): void {
    this.output.dispose();
    this.composer.dispose();
  }
}
