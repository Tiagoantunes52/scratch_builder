import * as THREE from 'three';

/**
 * What RenderPipeline shares with see-through materials (OVERLAY_LAYER): the
 * solid scene behind them, and the island mirrored in the sea. Uniform
 * objects, so shaders can take them as they are.
 */
export const sceneTextures = {
  /** The solid scene, before anything see-through is drawn over it. */
  uSceneColor: { value: null as THREE.Texture | null },
  uSceneDepth: { value: null as THREE.Texture | null },
  /** Drawing buffer size in pixels. */
  uResolution: { value: new THREE.Vector2(1, 1) },
  /** Camera near and far, to turn depth into distance. */
  uNearFar: { value: new THREE.Vector2(0.1, 1000) },
  /** The scene mirrored in the sea (see PlanarReflection), and its projection. */
  uReflection: { value: null as THREE.Texture | null },
  uReflMatrix: { value: new THREE.Matrix4() },
  /** 1 while the reflection is drawn, else 0. */
  uReflect: { value: 0 },
};

/** Where the sea is, for its reflection. The world sets it every frame. */
export const mirror = { level: 0, active: false };
