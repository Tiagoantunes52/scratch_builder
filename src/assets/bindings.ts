import { registerModel } from '../world/models/registry';
import type { AssetLibrary, ModelBuildOptions } from './AssetLibrary';

/**
 * Which loaded asset replaces which placeholder model. The keys are the model
 * names content already uses (content/nodes.ts, decoration), so swapping art
 * never touches gameplay. Add a line here after adding an asset to
 * scripts/build-assets.mjs.
 */
export const MODEL_BINDINGS: Record<string, { asset: string } & ModelBuildOptions> = {
  // Poly Haven "Island Tree 03" (≈2.6 m scan) as the jungle hardwood tree.
  hardwood: { asset: 'island_tree', scale: 2.2, yOffset: -0.05, lodDistances: [36, Infinity] },
  // Poly Haven "Tree Small 02" (≈4.5 m), the jungle's second tree (see hardwood_tree in content/nodes.ts).
  small_tree: { asset: 'small_tree', scale: 1.1, yOffset: -0.03, lodDistances: [36, Infinity] },
  // "Flora" coconut palm (≈12 m, scaled to ≈8.5 m), mixed with the fan palm (see palm in content/nodes.ts).
  coconut_palm: { asset: 'coconut_palm', scale: 0.72, yOffset: -0.05, lodDistances: [35, Infinity] },
  // "Free game ready palm" (a fan palm, ≈8 m).
  palm: { asset: 'fan_palm', scale: 1, yOffset: -0.05, lodDistances: [35, Infinity] },
  // "Cordyline indivisa" (Fab, ≈5.4 m) as the cabbage tree.
  cabbage_tree: { asset: 'cordyline', scale: 0.85, yOffset: -0.03, lodDistances: [40, Infinity] },
  // Megascans "Quartz Stone" (≈20 cm) scaled up to the ≈2 m flint outcrops in the highlands.
  flint_rock: { asset: 'quartz_stone', scale: 10, yOffset: -0.08, lodDistances: [35, Infinity] },
  // Megascans "Beach Rock" (≈40 cm, here ≈50 cm before each rock's own scale): decoration around the pond.
  pond_rock: { asset: 'beach_rock', scale: 1.2 },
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
  // Poly Haven "Coast Rocks 03" (21 × 28 m), scaled to ≈9 × 11 m patches along the shore.
  coast_rocks: { asset: 'coast_rocks', scale: 0.4, lodDistances: [60, Infinity] },
  // EVOLVE Studio "Forest Hut" (≈2.9 × 2.2 × 1.6 m), scaled so you can stand under it: the lean-to you build.
  lean_to_asset: { asset: 'forest_hut', scale: 1.2, yOffset: -0.02, lodDistances: [30, Infinity] },
  // Poly Haven "Anthurium" plants as jungle undergrowth (three variants).
  'anthurium#0': { asset: 'anthurium', variant: 'anthurium_botany_01_a', scale: 1.7 },
  'anthurium#1': { asset: 'anthurium', variant: 'anthurium_botany_01_b', scale: 1.7 },
  'anthurium#2': { asset: 'anthurium', variant: 'anthurium_botany_01_c', scale: 1.9 },
};

/** Register every binding whose asset actually loaded. */
export function applyAssetBindings(lib: AssetLibrary): string[] {
  const bound: string[] = [];
  for (const [key, b] of Object.entries(MODEL_BINDINGS)) {
    if (!lib.hasModel(b.asset, b.variant)) continue;
    registerModel(key, (sway) => lib.buildModel(b.asset, b, sway)!);
    bound.push(key);
  }
  return bound;
}
