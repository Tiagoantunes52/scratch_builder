import * as THREE from 'three';
import { CONFIG } from '../config';
import { AssetLibrary } from '../assets/AssetLibrary';
import type { Content } from '../content/Content';
import { Tokens } from '../services';
import { EventBus } from './EventBus';
import type { GameEvents } from './events';
import { GraphicsSettings } from './graphics';
import { Input } from './Input';
import type { GameContext, GameModule } from './Module';
import { RenderPipeline } from './RenderPipeline';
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
  /** Graphics quality; medium when left out. */
  graphics?: GraphicsSettings;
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

/** No canvas antialiasing: the pipeline multisamples its own HDR buffer. */
export const RENDERER_OPTIONS: THREE.WebGLRendererParameters = { antialias: false, powerPreference: 'high-performance' };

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

  constructor(opts: GameOptions) {
    this.modules = opts.modules;
    this.saveManager = opts.saveManager;
    this.save = opts.save ?? null;
    this.onNewGame = opts.onNewGame;

    const ids = new Set<string>();
    for (const m of this.modules) {
      if (ids.has(m.id)) throw new Error(`Two modules share the id "${m.id}"`);
      ids.add(m.id);
    }

    const renderer = opts.renderer ?? new THREE.WebGLRenderer(RENDERER_OPTIONS);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    // Keeps the sky blue and leaves green where ACES bleaches them (and AgX greys them).
    renderer.toneMapping = THREE.NeutralToneMapping;
    renderer.toneMappingExposure = 0.95;
    renderer.shadowMap.enabled = true;
    // Already soft-edged: three.js removed the separate PCFSoftShadowMap.
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.domElement.className = 'game-canvas';
    opts.container.appendChild(renderer.domElement);

    const uiRoot = document.createElement('div');
    uiRoot.className = 'ui-root';
    opts.container.appendChild(uiRoot);

    const camera = new THREE.PerspectiveCamera(55, opts.container.clientWidth / opts.container.clientHeight, 0.1, 2500);
    const scene = new THREE.Scene();
    const graphics = opts.graphics ?? new GraphicsSettings();
    const pipeline = new RenderPipeline(renderer, scene, camera);
    this.cleanup.push(graphics.apply((q) => pipeline.applyQuality(q)));
    pipeline.setSize(opts.container.clientWidth, opts.container.clientHeight);

    this.ctx = {
      scene,
      camera,
      renderer,
      pipeline,
      graphics,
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
      pipeline.setSize(w, h);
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
    const paused = ctx.state.paused;
    for (const m of this.modules) if (!paused || m.runWhilePaused) m.update?.(dt, ctx);
    for (const m of this.modules) if (!paused || m.runWhilePaused) m.lateUpdate?.(dt, ctx);
    if (render) ctx.pipeline.render(dt);
    ctx.input.endFrame();

    if (!paused) {
      this.autosaveTimer += dt;
      if (this.autosaveTimer >= ctx.config.save.autosaveSeconds) {
        this.autosaveTimer = 0;
        this.saveNow();
      }
    }
  }

  private frame = (now: number) => {
    this.rafId = requestAnimationFrame(this.frame);
    // The first frame's timestamp can be earlier than the performance.now() taken at start.
    const interval = now - this.lastTime;
    const dt = Math.max(0, Math.min(interval / 1000, MAX_DT));
    this.ctx.pipeline.adapt(interval);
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
    this.ctx.pipeline.dispose();
    this.ctx.renderer.dispose();
    this.ctx.renderer.forceContextLoss();
    this.ctx.renderer.domElement.remove();
    this.ctx.uiRoot.remove();
  }
}
