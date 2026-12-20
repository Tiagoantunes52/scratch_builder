import type * as THREE from 'three';
import type { ItemStack } from '../../content/types';
import type { PlayerAnim } from '../../services';

export interface InteractionOption {
  /** Verb shown in the prompt, e.g. "Chop". */
  label: string;
  available: boolean;
  /** Why it isn't available, e.g. "needs Stone Axe". */
  reason?: string;
  /** Items it uses up, shown next to the label. */
  cost?: ItemStack[];
  /** Seconds of work before `perform` runs (0 = instant). */
  duration: number;
  anim?: PlayerAnim;
  perform(): void;
}

export interface Interactable {
  /** Stable id, used to keep the same target highlighted between frames. */
  key: string;
  title: string;
  position: THREE.Vector3;
  /** Index 0 → primary key (E), index 1 → secondary key (Q). */
  options: InteractionOption[];
}

/** Anything that can offer interactions near the player implements this. */
export interface InteractionProvider {
  candidates(origin: THREE.Vector3, radius: number): Interactable[];
}

export interface WorkRequest {
  label: string;
  duration: number;
  anim?: PlayerAnim;
  /** Where the work happens: the player turns to face it. */
  facing?: THREE.Vector3;
  onComplete(): void;
  onCancel?(): void;
}

export interface WorkState {
  label: string;
  elapsed: number;
  duration: number;
}
