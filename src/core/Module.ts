import type * as THREE from 'three';
import type { GameConfig } from '../config';
import type { Content } from '../content/Content';
import type { EventBus } from './EventBus';
import type { GameEvents } from './events';
import type { GraphicsSettings } from './graphics';
import type { Input } from './Input';
import type { RenderPipeline } from './RenderPipeline';
import type { Services } from './Services';

export interface GameState {
  /** Simulation paused (pause menu). Rendering continues. */
  paused: boolean;
  /** World seed — same seed, same island. */
  seed: number;
  /** True when this session started from a save rather than a new game. */
  loadedFromSave: boolean;
}

/** Everything a module gets to work with. */
export interface GameContext {
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly renderer: THREE.WebGLRenderer;
  /** Draws the frame (HDR scene, then tone mapping). */
  readonly pipeline: RenderPipeline;
  /** Graphics quality; subscribe with `graphics.apply`. */
  readonly graphics: GraphicsSettings;
  readonly events: EventBus<GameEvents>;
  readonly services: Services;
  readonly input: Input;
  readonly content: Content;
  readonly config: GameConfig;
  readonly state: GameState;
  /** Root element for HTML UI overlays. */
  readonly uiRoot: HTMLElement;
}

/**
 * A feature of the game. Lifecycle, in order:
 *
 *  1. init(ctx)   – create objects and provide services. Services provided by
 *                   modules registered earlier are already available.
 *  2. load(data)  – only when continuing a save: restore this module's slice.
 *  3. start(ctx)  – every service exists; wire up cross-module behaviour.
 *  4. update(dt) / lateUpdate(dt) every frame (skipped while paused unless
 *                 `runWhilePaused`).
 *  5. save()      – return a JSON-serialisable slice (stored under `id`).
 *
 * New features (e.g. puzzles) are added as new modules; existing modules
 * don't need to know about them.
 */
export interface GameModule {
  readonly id: string;
  readonly runWhilePaused?: boolean;
  init?(ctx: GameContext): void;
  load?(data: unknown): void;
  start?(ctx: GameContext): void;
  update?(dt: number, ctx: GameContext): void;
  lateUpdate?(dt: number, ctx: GameContext): void;
  save?(): unknown;
  dispose?(): void;
}
