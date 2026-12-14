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
  // "Free game ready palm" (a fan palm, ≈8 m) for all palms.
  palm: { asset: 'fan_palm', scale: 1, yOffset: -0.05, lodDistances: [35, Infinity] },
  // "Cordyline indivisa" (Fab, ≈5.4 m) as the cabbage tree.
  cabbage_tree: { asset: 'cordyline', scale: 0.85, yOffset: -0.03, lodDistances: [40, Infinity] },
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
