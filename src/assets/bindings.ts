import * as THREE from 'three';
import { propMaterial } from '../world/materials';
import { getNatureModel } from '../world/models/nature';
import { registerTimberPhoto, type TimberKind } from '../world/models/timber';
import { registerModel, type Model } from '../world/models/registry';
import type { AssetLibrary, ModelBuildOptions } from './AssetLibrary';

/**
 * Which loaded asset replaces which placeholder model. The keys are the model
 * names content already uses (content/nodes.ts, decoration), so swapping art
 * never touches gameplay. Add a line here after adding an asset to
 * scripts/build-assets.mjs.
 */
export const MODEL_BINDINGS: Record<string, { asset: string } & ModelBuildOptions> = {
  // Poly Haven "Island Tree 03" (≈2.6 m scan) as the jungle hardwood tree.
  hardwood: { asset: 'island_tree', scale: 2.2, yOffset: -0.05, lodDistances: [22, 60, Infinity] },
  // Poly Haven "Tree Small 02" (≈4.5 m), the jungle's second tree (see hardwood_tree in content/nodes.ts).
  small_tree: { asset: 'small_tree', scale: 1.1, yOffset: -0.03, lodDistances: [22, 60, Infinity] },
  // "Flora" coconut palm (≈12 m, scaled to ≈8.5 m), mixed with the fan palm (see palm in content/nodes.ts).
  coconut_palm: { asset: 'coconut_palm', scale: 0.72, yOffset: -0.05, lodDistances: [35, Infinity] },
  // "Plant Series – Palm Tree" (a fan palm, ≈8 m).
  palm: { asset: 'fan_palm', scale: 1, yOffset: -0.05, lodDistances: [35, Infinity] },
  // "Cordyline indivisa" (Fab, ≈5.4 m) as the cabbage tree.
  cabbage_tree: { asset: 'cordyline', scale: 0.85, yOffset: -0.03, lodDistances: [40, Infinity] },
  // Poly Haven "Boulder 01" (≈1.8 m): the flint outcrops in the highlands.
  flint_rock: { asset: 'boulder', scale: 1.15, yOffset: -0.08, lodDistances: [35, Infinity] },
  // The same scan at hand size is the loose stones you pick up.
  stone: { asset: 'rock', scale: 0.75, yOffset: -0.02 },
  // Poly Haven "Rock 07" (≈40 cm, here ≈50 cm before each rock's own scale): decoration around the pond.
  pond_rock: { asset: 'rock', scale: 1.2 },
  // From "Low Poly Tree Scene Free": reeds and small trees around the pond.
  'reed#0': { asset: 'pond_grass', variant: 'tuft_small', scale: 2.4 },
  'reed#1': { asset: 'pond_grass', variant: 'tuft_dense', scale: 2.0 },
  'shrub#0': { asset: 'pond_shrub', variant: 'shrub_a', scale: 1.9, lodDistances: [40, Infinity] },
  'shrub#1': { asset: 'pond_shrub', variant: 'shrub_b', scale: 2.0, lodDistances: [40, Infinity] },
  // Poly Haven "Fern 02": four ferns in the jungle undergrowth.
  'fern#0': { asset: 'fern', variant: 'fern_02_a', scale: 1.9, lodDistances: [15, Infinity] },
  'fern#1': { asset: 'fern', variant: 'fern_02_b', scale: 1.7, lodDistances: [15, Infinity] },
  'fern#2': { asset: 'fern', variant: 'fern_02_c', scale: 1.8, lodDistances: [15, Infinity] },
  'fern#3': { asset: 'fern', variant: 'fern_02_d', scale: 1.9, lodDistances: [15, Infinity] },
  // Patches of small plants (≈2.5 m across): the jungle's undergrowth.
  'undergrowth#0': { asset: 'fern_patch', variant: 'fern_patch', lodDistances: [14, 34, Infinity] },
  'undergrowth#1': { asset: 'calathea_patch', variant: 'calathea_patch', lodDistances: [14, 34, Infinity] },
  'undergrowth#2': { asset: 'seedling_patch', variant: 'seedling_patch', lodDistances: [12, 30, Infinity] },
  'undergrowth#3': { asset: 'sapling_patch', variant: 'sapling_patch_a', lodDistances: [18, 45, Infinity] },
  'undergrowth#4': { asset: 'sapling_patch', variant: 'sapling_patch_b', lodDistances: [18, 45, Infinity] },
  // Poly Haven "Coast Rocks 03" (21 × 28 m), scaled to ≈9 × 11 m patches along the shore.
  coast_rocks: { asset: 'coast_rocks', scale: 0.4, lodDistances: [60, Infinity] },
  // Poly Haven "Anthurium" plants as jungle undergrowth (three variants).
  'anthurium#0': { asset: 'anthurium', variant: 'anthurium_botany_01_a', scale: 1.7 },
  'anthurium#1': { asset: 'anthurium', variant: 'anthurium_botany_01_b', scale: 1.7 },
  'anthurium#2': { asset: 'anthurium', variant: 'anthurium_botany_01_c', scale: 1.9 },
};

/** Tree materials whose bark tiles seamlessly, reused for building pieces; `metres` is how much one tile covers. */
const TIMBER_PHOTOS: Record<'bark' | 'roughBark', { asset: string; material: string; metres: number }> = {
  bark: { asset: 'small_tree', material: 'tree_small_02_branches', metres: 0.7 },
  roughBark: { asset: 'island_tree', material: 'island_tree_03_branches', metres: 0.6 },
};

/** Scanned rocks placed around a small generated model (its key in world/models/nature.ts). */
const ROCK_SCENES: Record<string, { detail: string; rocks: Array<{ at: [number, number, number]; turn: number; scale: [number, number, number] }> }> = {
  spring: {
    detail: 'spring_spout',
    rocks: [
      { at: [0.78, 0.02, 0.05], turn: 0.4, scale: [2.3, 3.2, 2.1] },
      { at: [0.35, -0.04, 0.5], turn: 2.1, scale: [1.5, 1.7, 1.5] },
      { at: [0.4, -0.04, -0.52], turn: 4.0, scale: [1.7, 1.6, 1.4] },
    ],
  },
  shellfish: { detail: 'tide_pool_life', rocks: [{ at: [0.04, -0.13, 0], turn: 0.7, scale: [2.5, 1.35, 3.4] }] },
};

function rockScene(lib: AssetLibrary, scene: (typeof ROCK_SCENES)[string]): Model {
  const rock = lib.buildModel('rock', {}, 0)!.lods[0].parts;
  const up = new THREE.Vector3(0, 1, 0);
  const parts = scene.rocks.flatMap(({ at, turn, scale }) => {
    const m = new THREE.Matrix4().compose(new THREE.Vector3(...at), new THREE.Quaternion().setFromAxisAngle(up, turn), new THREE.Vector3(...scale));
    return rock.map((p) => ({ geometry: p.geometry.clone().applyMatrix4(m), material: p.material }));
  });
  parts.push({ geometry: getNatureModel(scene.detail), material: propMaterial(0, true) });
  return { lods: [{ parts, maxDistance: Infinity }] };
}

/** Register every binding whose asset actually loaded. */
export function applyAssetBindings(lib: AssetLibrary): string[] {
  const bound: string[] = [];
  for (const [key, b] of Object.entries(MODEL_BINDINGS)) {
    if (!lib.hasModel(b.asset, b.variant)) continue;
    registerModel(key, (sway) => lib.buildModel(b.asset, b, sway)!);
    bound.push(key);
  }
  if (lib.hasModel('rock')) {
    for (const [key, scene] of Object.entries(ROCK_SCENES)) {
      registerModel(key, () => rockScene(lib, scene));
      bound.push(key);
    }
  }
  for (const [kind, p] of Object.entries(TIMBER_PHOTOS)) {
    const source = lib.material(p.asset, p.material);
    if (source) registerTimberPhoto(kind as TimberKind, source, p.metres);
  }
  return bound;
}
