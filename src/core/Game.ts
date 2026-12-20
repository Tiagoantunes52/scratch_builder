import * as THREE from 'three';
import { CONFIG } from '../config';
import { AssetLibrary } from '../assets/AssetLibrary';
import type { Content } from '../content/Content';
import { Tokens } from '../services';
import { EventBus } from './EventBus';
import type { GameEvents } from './events';
import { Input } from './Input';
import type { GameContext, GameModule } from './Module';
import type { SaveData, SaveManager } from './SaveManager';
import { Services } from './Services';

export interface GameOptions {
  container: HTMLElement;
  content: Content;
  modules: GameModule[];
  seed: number;
  saveManager: SaveManager;
  /** Present when continuing a saved game. */
  save?: SaveData | null;
  /** Loaded art; without it everything uses placeholder models. */
  assets?: AssetLibrary;
  /** Renderer created before asset loading so KTX2 can detect GPU support. */
  renderer?: THREE.WebGLRenderer;
  /** Enables a repeatable camera orbit and render-cost overlay. */
  benchmark?: boolean;
  onNewGame: () => void;
}

/** Controls exposed to modules/UI through the `game` service. */
export interface GameControls {
  saveNow(): void;
  setPaused(paused: boolean): void;
  isPaused(): boolean;
  newGame(): void;
}

const MAX_DT = 0.1;

export class Game implements GameControls {
  readonly ctx: GameContext;
  private readonly modules: GameModule[];
  private readonly saveManager: SaveManager;
  private readonly save: SaveData | null;
  private readonly onNewGame: () => void;
  private rafId = 0;
  private lastTime = 0;
  private autosaveTimer = 0;
  private cleanup: Array<() => void> = [];
  private benchmark = false;
  private benchmarkElapsed = 0;
  private benchmarkUi?: HTMLPreElement;
  private benchmarkUiElapsed = 0;
  private benchmarkFrameMs = 0;
  private readonly benchmarkFocus = new THREE.Vector3();
  private benchmarkSamples: Array<{ frame: number; update: number; render: number }> = [];

  constructor(opts: GameOptions) {
    this.modules = opts.modules;
    this.saveManager = opts.saveManager;
    this.save = opts.save ?? null;
    this.onNewGame = opts.onNewGame;
    this.benchmark = !!opts.benchmark;

    const ids = new Set<string>();
    for (const m of this.modules) {
      if (ids.has(m.id)) throw new Error(`Two modules share the id "${m.id}"`);
      ids.add(m.id);
    }

    const renderer = opts.renderer ?? new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(opts.container.clientWidth, opts.container.clientHeight);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.0;
    renderer.shadowMap.enabled = true;
    // Soft PCF filtering reduces the visibly hard edges on the moving sun shadows.
    // Keep the existing 2048² shadow map: increasing its area is a separate,
    // measurable quality/performance trade-off rather than a free improvement.
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.domElement.className = 'game-canvas';
    opts.container.appendChild(renderer.domElement);

    const uiRoot = document.createElement('div');
    uiRoot.className = 'ui-root';
    opts.container.appendChild(uiRoot);
    if (this.benchmark) {
      const panel = document.createElement('pre');
      panel.className = 'render-benchmark';
      panel.textContent = 'Benchmark starting…';
      opts.container.appendChild(panel);
      this.benchmarkUi = panel;
      this.cleanup.push(() => panel.remove());
    }

    const camera = new THREE.PerspectiveCamera(55, opts.container.clientWidth / opts.container.clientHeight, 0.1, 2500);
    const scene = new THREE.Scene();

    this.ctx = {
      scene,
      camera,
      renderer,
      events: new EventBus<GameEvents>(),
      services: new Services(),
      input: new Input(renderer.domElement),
      content: opts.content,
      config: CONFIG,
      state: { paused: false, seed: opts.seed, loadedFromSave: !!this.save },
      uiRoot,
    };
    this.ctx.services.provide(Tokens.game, this);
    this.ctx.services.provide(Tokens.assets, opts.assets ?? new AssetLibrary());

    const onResize = () => {
      const w = opts.container.clientWidth;
      const h = opts.container.clientHeight;
      renderer.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    window.addEventListener('resize', onResize);
    this.cleanup.push(() => window.removeEventListener('resize', onResize));

    const onHide = () => {
      if (document.visibilityState === 'hidden') this.saveNow();
    };
    document.addEventListener('visibilitychange', onHide);
    this.cleanup.push(() => document.removeEventListener('visibilitychange', onHide));
  }

  start(): void {
    for (const m of this.modules) m.init?.(this.ctx);
    if (this.save) this.saveManager.apply(this.save, this.modules);
    for (const m of this.modules) m.start?.(this.ctx);
    this.lastTime = performance.now();
    this.rafId = requestAnimationFrame(this.frame);
  }

  /** Advance the simulation by `dt` seconds and render (tests can skip rendering). */
  step(dt: number, render = true): void {
    const { ctx } = this;
    const frameStart = performance.now();
    const paused = ctx.state.paused;
    const updateStart = frameStart;
    for (const m of this.modules) if (!paused || m.runWhilePaused) m.update?.(dt, ctx);
    for (const m of this.modules) if (!paused || m.runWhilePaused) m.lateUpdate?.(dt, ctx);
    const updateMs = performance.now() - updateStart;
    if (this.benchmark) this.applyBenchmarkCamera(this.benchmarkFrameMs ? this.benchmarkFrameMs / 1000 : dt);
    const renderStart = performance.now();
    if (render) ctx.renderer.render(ctx.scene, ctx.camera);
    const renderMs = performance.now() - renderStart;
    if (this.benchmark && render) this.recordBenchmark(this.benchmarkFrameMs || dt * 1000, updateMs, renderMs);
    ctx.input.endFrame();

    if (!paused) {
      this.autosaveTimer += dt;
      if (this.autosaveTimer >= ctx.config.save.autosaveSeconds) {
        this.autosaveTimer = 0;
        this.saveNow();
      }
    }
  }

  /** 90-second camera orbit around a fixed island seed for comparable captures. */
  private applyBenchmarkCamera(dt: number): void {
    this.benchmarkElapsed += dt;
    const angle = (this.benchmarkElapsed / 90) * Math.PI * 2;
    const player = this.ctx.services.tryGet(Tokens.player);
    if (player) this.benchmarkFocus.copy(player.position);
    const radius = 46;
    const camera = this.ctx.camera;
    camera.position.set(this.benchmarkFocus.x + Math.cos(angle) * radius, this.benchmarkFocus.y + 30, this.benchmarkFocus.z + Math.sin(angle) * radius);
    camera.lookAt(this.benchmarkFocus.x, this.benchmarkFocus.y + 2, this.benchmarkFocus.z);
  }

  private recordBenchmark(frameMs: number, updateMs: number, renderMs: number): void {
    this.benchmarkSamples.push({ frame: frameMs, update: updateMs, render: renderMs });
    if (this.benchmarkSamples.length > 180) this.benchmarkSamples.shift();
    this.benchmarkUiElapsed += frameMs;
    if (this.benchmarkUiElapsed < 250 || !this.benchmarkUi) return;
    this.benchmarkUiElapsed = 0;
    const samples = this.benchmarkSamples;
    const avg = (pick: (sample: (typeof samples)[number]) => number) => samples.reduce((sum, sample) => sum + pick(sample), 0) / Math.max(1, samples.length);
    const info = this.ctx.renderer.info;
    this.benchmarkUi.textContent = [
      'Render benchmark  |  fixed seed + 90s orbit',
      `Frame ${avg((s) => s.frame).toFixed(1)} ms avg  (${(1000 / Math.max(1, avg((s) => s.frame))).toFixed(0)} FPS)`,
      `CPU update ${avg((s) => s.update).toFixed(1)} ms  |  render submit ${avg((s) => s.render).toFixed(1)} ms`,
      `Draw calls ${info.render.calls}  |  triangles ${info.render.triangles.toLocaleString()}`,
      `Geometries ${info.memory.geometries}  |  textures ${info.memory.textures}`,
    ].join('\n');
  }

  private frame = (now: number) => {
    this.rafId = requestAnimationFrame(this.frame);
    // The first frame's timestamp can be earlier than the performance.now() taken at start.
    this.benchmarkFrameMs = Math.max(0, now - this.lastTime);
    const dt = Math.max(0, Math.min(this.benchmarkFrameMs / 1000, MAX_DT));
    this.lastTime = now;
    this.step(dt);
  };

  /** Stop the automatic loop (tests drive frames with step()). */
  stopLoop(): void {
    cancelAnimationFrame(this.rafId);
  }

  saveNow(): void {
    try {
      const data = this.saveManager.collect(this.ctx.state.seed, this.modules);
      this.saveManager.write(data);
      this.ctx.events.emit('game:saved', { at: data.savedAt });
    } catch (err) {
      console.error('[save] failed', err);
    }
  }

  setPaused(paused: boolean): void {
    this.ctx.state.paused = paused;
  }

  isPaused(): boolean {
    return this.ctx.state.paused;
  }

  newGame(): void {
    this.onNewGame();
  }

  dispose(): void {
    cancelAnimationFrame(this.rafId);
    for (const m of [...this.modules].reverse()) m.dispose?.();
    this.cleanup.forEach((fn) => fn());
    this.ctx.input.dispose();
    this.ctx.events.clear();
    this.ctx.renderer.dispose();
    this.ctx.renderer.forceContextLoss();
    this.ctx.renderer.domElement.remove();
    this.ctx.uiRoot.remove();
  }
}
