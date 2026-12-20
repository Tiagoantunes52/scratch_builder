import type * as THREE from 'three';

/**
 * Drawn in a second pass, over the finished solid scene: water, rain, fire and
 * other see-through things (see RenderPipeline). Lights don't reach this layer,
 * so it's for materials that light themselves.
 */
export const OVERLAY_LAYER = 2;

/** Also drawn into the sea's reflection (see PlanarReflection): the big things, to keep it cheap. Lights too. */
export const REFLECTION_LAYER = 3;

/** Let an object, and everything in it, show in the sea. */
export function showInReflection<T extends THREE.Object3D>(object: T): T {
  object.traverse((o) => o.layers.enable(REFLECTION_LAYER));
  return object;
}

/** Draw an object, and everything in it, over the finished solid scene. */
export function drawAsOverlay<T extends THREE.Object3D>(object: T): T {
  object.traverse((o) => o.layers.set(OVERLAY_LAYER));
  return object;
}
