/**
 * Content definitions. Everything the player can find, carry, craft or build is
 * described as plain data here, and systems interpret it. Adding a resource or
 * a recipe should never require touching system code.
 */

import type { PlayerAnim } from '../services';

export type Biome = 'deep' | 'shallows' | 'beach' | 'grass' | 'jungle' | 'rock';
export type ToolType = 'axe' | 'spear';

export interface NeedEffects {
  hunger?: number;
  thirst?: number;
  health?: number;
  stamina?: number;
}

export interface ItemStack {
  item: string;
  count: number;
}

export interface ItemDef {
  id: string;
  name: string;
  /** Emoji for now; can become an image path later without changing callers. */
  icon: string;
  /** Optional CSS filter to tell similar icons apart (e.g. darker = hardwood). */
  iconFilter?: string;
  description: string;
  category: 'material' | 'food' | 'tool';
  maxStack: number;
  tool?: { type: ToolType; tier: number };
  /** Effects applied when eaten/drunk. Presence makes the item consumable. */
  food?: NeedEffects;
}

export interface RecipeDef {
  id: string;
  output: ItemStack;
  inputs: ItemStack[];
  /** Seconds of work. */
  time: number;
  /** A station that must be nearby (provided by a placed buildable). */
  station?: string;
  /** Milestone id that unlocks this recipe. */
  requires?: string;
}

export interface YieldDef {
  item: string;
  count: number | [min: number, max: number];
  /** 0..1, default 1. */
  chance?: number;
}

export interface NodeActionDef {
  id: string;
  label: string;
  /** Minimum tool needed. Better tools work faster. */
  tool?: { type: ToolType; tier: number };
  /** Seconds of work with the minimum tool (or bare hands). */
  duration: number;
  yields?: YieldDef[];
  effects?: NeedEffects;
  /** Removes the node from the world (it respawns after `respawnHours`). */
  removesNode?: boolean;
  /** Never runs out (e.g. drinking from the spring). */
  infinite?: boolean;
  /** Only possible while the node is above the current water level (tides). */
  requiresExposed?: boolean;
  /** How the player moves while doing it (see PlayerAnim). */
  anim?: PlayerAnim;
}

export interface SpawnRule {
  count: number;
  biomes?: Biome[];
  /** Absolute terrain height range (sea level = 0). */
  height?: [number, number];
  /** Max terrain slope (rise over run). */
  maxSlope?: number;
  /** Minimum distance to any other node. */
  minSpacing?: number;
  /** Guarantee this many within `radius` metres of the player's start. */
  nearSpawn?: { count: number; radius: number };
  /** Place at a special world feature instead of scattering. */
  at?: 'spring';
  /**
   * Set this on resources added after islands (and saves) already exist.
   * They're placed after all other resources, with their own random numbers,
   * so every existing resource on an island stays exactly where it was and
   * old saves keep working.
   */
  late?: boolean;
}

export interface NodeDef {
  id: string;
  name: string;
  /** Key in the model library (world/models). */
  model: string;
  /**
   * Several looks for one resource, for variety: each node picks one of these
   * model keys, more often the heavier `weight` (default 1). The pick depends
   * only on the node's position, so it never changes. A key with no model
   * falls back to `model`.
   */
  models?: Array<{ model: string; weight?: number }>;
  /** Key in the node renderer registry. Defaults to 'instanced'. */
  renderer?: string;
  /** Index 0 is bound to the primary key (E), index 1 to the secondary key (Q). */
  actions: NodeActionDef[];
  /** Number of non-removing gathers before the node is depleted. */
  uses?: number;
  /** In-game hours until a depleted node is full again. */
  refillHours?: number;
  /** In-game hours until a removed node grows back. */
  respawnHours?: number;
  collider?: { radius: number; height: number };
  scale?: [min: number, max: number];
  castShadow?: boolean;
  /** How much the wind sways it (0 = rigid). */
  sway?: number;
  spawn: SpawnRule;
}

export type PlacementKind = 'free' | 'platform' | 'edge' | 'roof' | 'ramp';

export interface BuildableDef {
  id: string;
  name: string;
  icon: string;
  description: string;
  cost: ItemStack[];
  /** Placement strategy key (see modules/building/placement.ts). */
  placement: PlacementKind;
  /** Key in the piece model library (world/models/pieces.ts). */
  model: string;
  /** Milestone id that unlocks this piece. */
  requires?: string;
  /** Crafting station this piece provides when placed. */
  station?: string;
  /** For fires: what it takes to light it again after the rain put it out. */
  relight?: ItemStack[];
  /** For thatch, which storms wear down: what it takes to repair when completely worn. Less wear costs less. */
  repair?: ItemStack[];
  /** For basins: holds this many drinks, filling at `perHour` in heavy rain. Each restores `thirst`. */
  rainwater?: { capacity: number; perHour: number; thirst: number };
}

export interface ProgressStats {
  gathered: Record<string, number>;
  crafted: Record<string, number>;
  placed: Record<string, number>;
  consumed: Record<string, number>;
  /** Node/building actions performed, keyed "<nodeOrPiece>:<action>". */
  actions: Record<string, number>;
}

export interface MilestoneDef {
  id: string;
  title: string;
  /** Shown as the current objective until completed. */
  hint: string;
  order: number;
  check: (s: ProgressStats) => boolean;
  /** Human-readable list of what this unlocks, for the banner. */
  unlocks?: string[];
}
