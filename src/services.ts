import type * as THREE from 'three';
import type { AssetLibrary } from './assets/AssetLibrary';
import type { GameControls } from './core/Game';
import { token } from './core/Services';
import type { MilestoneDef, NeedEffects, ProgressStats, ItemStack, ToolType } from './content/types';
import type { Inventory } from './modules/inventory/Inventory';
import type { CharacterLook } from './modules/player/look';
import type { Interactable, InteractionProvider, WorkRequest, WorkState } from './modules/interaction/types';
import type { HeightField } from './world/HeightField';
import type { IslandData } from './world/IslandGenerator';
import type { LightPool } from './world/LightPool';
import type { PhysicsWorld } from './world/Physics';
import type { RoofSpot } from './world/Rain';

/**
 * Service interfaces shared between modules. Modules depend on these
 * interfaces (not on each other's classes), so any module can be replaced or
 * extended without touching the rest.
 */

export interface TimeService {
  /** 0..24 */
  readonly hours: number;
  readonly day: number;
  /** In-game hours since the start of the game. */
  readonly totalHours: number;
  /** Current sea level offset in metres (tide). */
  readonly tideLevel: number;
  readonly tideRising: boolean;
  /** 0 at night, 1 in full daylight. */
  readonly daylight: number;
  isNight(): boolean;
  /** Fast-forward to the next time the clock shows `hour`. */
  advanceTo(hour: number): void;
}

export interface WorldService {
  readonly island: IslandData;
  readonly heightfield: HeightField;
  readonly physics: PhysicsWorld;
  readonly lights: LightPool;
  /** Calm sea level right now (moves with the tide). */
  waterLevel(): number;
  /** Actual sea surface at a point: tide plus waves. */
  surfaceAt(x: number, z: number): number;
  /** Water depth at a point, to the wavy surface (0 on dry land). */
  waterDepthAt(x: number, z: number): number;
  /** Keep grass and small plants off a circle (under a building); `keepGrass` only removes the plants. Returns a function that undoes it. */
  clearGround(x: number, z: number, radius: number, keepGrass?: boolean): () => void;
  /** Dim the ambient light on the ground (under a tree or floor). Returns a function that undoes it. */
  addShade(x: number, z: number, radius: number, strength: number): () => void;
  /** 0..1: how much of the sun (or moon) the clouds let through at a point. */
  sunThroughClouds(x: number, z: number): number;
}

/**
 * What the player's body is doing; the character plays a matching animation.
 * chop/knap/spear show the tool in hand. gather = grab at chest height,
 * harvest = bend down and pull, pickup = bend down and take.
 */
export type PlayerAnim =
  | 'idle'
  | 'work'
  | 'chop'
  | 'knap'
  | 'spear'
  | 'gather'
  | 'harvest'
  | 'pickup'
  | 'drink'
  | 'craft'
  | 'eat'
  | 'sleep'
  | 'none';

export interface PlayerService {
  /** Feet position. */
  readonly position: THREE.Vector3;
  readonly yaw: number;
  readonly forward: THREE.Vector3;
  readonly swimming: boolean;
  /** Set while the player is busy working; blocks movement. */
  busy: boolean;
  /** `duration` (seconds of work) lets one-off motions fit the work time. */
  setAnim(anim: PlayerAnim, duration?: number): void;
  /** Turn towards a point (while working on it). */
  face(x: number, z: number): void;
  /** How the character looks (body, skin, hair, clothes); saved with the game. */
  readonly look: CharacterLook;
  setLook(look: CharacterLook): void;
  /** Whether the art for the animated character loaded (else a placeholder is shown). */
  readonly hasCharacterArt: boolean;
  /** Point the camera at the character (for the Character panel); false restores it. */
  portrait(on: boolean): void;
  teleport(x: number, z: number, yaw?: number): void;
  readonly respawnPoint: { x: number; z: number };
  setRespawn(x: number, z: number): void;
}

export interface InventoryService {
  readonly inventory: Inventory;
  /** Adds items; returns how many did not fit. */
  give(item: string, count: number): number;
  take(item: string, count: number): boolean;
  count(item: string): number;
  hasAll(stacks: ItemStack[]): boolean;
  takeAll(stacks: ItemStack[]): boolean;
  canFit(item: string, count: number): boolean;
  bestTool(type: ToolType): { item: string; tier: number } | null;
  /** Eat/drink an item. Returns false if it isn't consumable or missing. */
  consume(item: string): boolean;
  /** Eat whatever helps most right now. Returns the item eaten, if any. */
  consumeBest(): string | null;
}

export interface Needs {
  health: number;
  hunger: number;
  thirst: number;
  stamina: number;
}

export interface NeedsService {
  readonly values: Readonly<Needs>;
  apply(effects: NeedEffects): void;
  set(values: Partial<Needs>): void;
  /** Spend stamina; returns false if there wasn't enough. */
  useStamina(amount: number): boolean;
}

export interface InteractionService {
  addProvider(provider: InteractionProvider): () => void;
  startWork(work: WorkRequest): boolean;
  cancelWork(): void;
  readonly work: WorkState | null;
  /** What the player is currently looking at, if anything. */
  readonly target: Interactable | null;
}

export interface CraftCheck {
  ok: boolean;
  missing: ItemStack[];
  locked: boolean;
  needsStation?: string;
  noRoom: boolean;
}

export interface CraftingService {
  check(recipeId: string): CraftCheck;
  craft(recipeId: string): boolean;
}

export interface BuildingService {
  /** Working stations (a fire has to burn) within `radius` of a point. */
  stationsNear(pos: THREE.Vector3, radius: number): Set<string>;
  /** Metres to the nearest working station of a kind; Infinity when there is none. */
  distanceToStation(station: string, pos: THREE.Vector3): number;
  /** Everything that keeps rain out. */
  roofs(): RoofSpot[];
  readonly selected: string | null;
  /** Enter build mode with a piece, or leave it with null. */
  select(buildableId: string | null): void;
  /** Current placement preview, for the HUD. */
  readonly status: { name: string; valid: boolean; reason?: string } | null;
}

export interface ProgressionService {
  readonly stats: ProgressStats;
  isCompleted(milestoneId: string): boolean;
  /** True when `requires` is empty or that milestone is complete. */
  isUnlocked(requires?: string): boolean;
  currentObjective(): MilestoneDef | null;
  completedCount(): number;
  /** Count a named action (e.g. "spring:drink") for milestone checks. */
  recordAction(key: string): void;
}

export interface WeatherService {
  /** All 0..1. `clouds`: 0 is fair, 1 overcast. */
  readonly clouds: number;
  readonly rain: number;
  readonly storm: number;
  /** Rain (0..1) at any game time, e.g. to catch up after sleeping. */
  rainAt(totalHours: number): number;
  /** Storm strength (0..1) at any game time. */
  stormAt(totalHours: number): number;
  /** How soaked the ground is. */
  readonly wetness: number;
  /** Brightness of lightning right now. */
  readonly flash: number;
}

export interface AudioService {
  /** 0..1 */
  readonly volume: number;
  setVolume(volume: number): void;
}

export interface UIPanel {
  readonly id: string;
  readonly element: HTMLElement;
  onOpen?(): void;
  onClose?(): void;
}

export interface UIService {
  toast(text: string, kind?: 'info' | 'good' | 'warn'): void;
  banner(title: string, subtitle?: string): void;
  /** Fade to black, run `during`, fade back in. */
  fadeThrough(during: () => void, holdMs?: number): Promise<void>;
  registerPanel(panel: UIPanel): void;
  openPanel(id: string | null): void;
  togglePanel(id: string): void;
  readonly openPanelId: string | null;
}

export const Tokens = {
  game: token<GameControls>('game'),
  /** Loaded art (models, textures). Missing assets fall back to placeholders. */
  assets: token<AssetLibrary>('assets'),
  time: token<TimeService>('time'),
  world: token<WorldService>('world'),
  player: token<PlayerService>('player'),
  inventory: token<InventoryService>('inventory'),
  needs: token<NeedsService>('needs'),
  interaction: token<InteractionService>('interaction'),
  crafting: token<CraftingService>('crafting'),
  building: token<BuildingService>('building'),
  progression: token<ProgressionService>('progression'),
  ui: token<UIService>('ui'),
  audio: token<AudioService>('audio'),
  weather: token<WeatherService>('weather'),
};

export type { NeedEffects };
