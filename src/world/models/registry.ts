import type * as THREE from 'three';
import { propMaterial } from '../materials';
import { getNatureModel, hasNatureModel, isLeafyModel, isSmoothModel } from './nature';

/**
 * One place to ask "what does X look like?". Content refers to models by key
 * ("palm", "hardwood"); a key resolves to a loaded asset when one is bound to
 * it (see assets/bindings.ts) and to the procedural placeholder otherwise.
 */

export interface ModelPart {
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
}

export interface ModelLOD {
  parts: ModelPart[];
  /** Use this level up to this distance from the camera (metres). */
  maxDistance: number;
}

export interface Model {
  /** Ordered from most to least detailed. */
  lods: ModelLOD[];
}

/** Builds a model for a given wind-sway amount (materials depend on it). */
export type ModelFactory = (sway: number) => Model;

const factories = new Map<string, ModelFactory>();
const cache = new Map<string, Model>();

export function registerModel(key: string, factory: ModelFactory): void {
  factories.set(key, factory);
  for (const k of [...cache.keys()]) if (k.startsWith(`${key}|`)) cache.delete(k);
}

export function hasModel(key: string): boolean {
  return factories.has(key) || hasNatureModel(key);
}

/** Resolve a model; `fallback` is used when nothing is registered under `key`. */
export function getModel(key: string, sway = 0, fallback?: string): Model {
  const cacheKey = `${key}|${sway}`;
  let model = cache.get(cacheKey);
  if (model) return model;
  const factory = factories.get(key);
  if (factory) model = factory(sway);
  else {
    const proceduralKey = hasNatureModel(key) ? key : (fallback ?? key);
    model = { lods: [{ parts: [{ geometry: getNatureModel(proceduralKey), material: propMaterial(sway, isSmoothModel(proceduralKey), isLeafyModel(proceduralKey)) }], maxDistance: Infinity }] };
  }
  cache.set(cacheKey, model);
  return model;
}
