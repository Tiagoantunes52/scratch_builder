import type * as THREE from 'three';

/**
 * Drawn in a second pass, over the finished solid scene: water, rain, fire and
 * other see-through things (see RenderPipeline). Lights don't reach this layer,
 * so it's for materials that light themselves.
 */
export const OVERLAY_LAYER = 2;

/** Draw an object, and everything in it, over the finished solid scene. */
export function drawAsOverlay<T extends THREE.Object3D>(object: T): T {
  object.traverse((o) => o.layers.set(OVERLAY_LAYER));
  return object;
}
