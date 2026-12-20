import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { PlanarReflection } from '../src/core/PlanarReflection';

/** Where the reflection texture shows a world point, as the water shader looks it up. */
const lookup = (m: THREE.Matrix4, p: THREE.Vector3) => {
  const v = new THREE.Vector4(p.x, p.y, p.z, 1).applyMatrix4(m);
  return new THREE.Vector2(v.x / v.w, v.y / v.w);
};

describe('Sea reflection', () => {
  for (const level of [0, -0.4, 0.6]) {
    it(`shows a point above the water where its mirror image lies (water at ${level} m)`, () => {
      const camera = new THREE.PerspectiveCamera(55, 16 / 9, 0.1, 2500);
      camera.position.set(3, 4.5, -2);
      camera.lookAt(12, level, 25);
      camera.updateMatrixWorld();
      const reflection = new PlanarReflection();
      reflection.aim(camera, level);

      // A palm top on the shore, and its mirror image under the water.
      const top = new THREE.Vector3(9, level + 6, 31);
      const image = top.clone().setY(2 * level - top.y);
      // The water point where the eye sees that image.
      const t = (camera.position.y - level) / (camera.position.y - image.y);
      const water = camera.position.clone().lerp(image, t);
      expect(water.y).toBeCloseTo(level, 6);

      const seen = lookup(reflection.textureMatrix, water);
      // Same place in the reflection texture: the projection of the palm top by the mirror camera.
      const ndc = top.clone().project(reflection.camera);
      expect(seen.x).toBeCloseTo(ndc.x * 0.5 + 0.5, 4);
      expect(seen.y).toBeCloseTo(ndc.y * 0.5 + 0.5, 4);
      expect(seen.x).toBeGreaterThan(0);
      expect(seen.x).toBeLessThan(1);
      expect(seen.y).toBeGreaterThan(0);
      expect(seen.y).toBeLessThan(1);
    });
  }

  it('cuts away what lies under the water', () => {
    const camera = new THREE.PerspectiveCamera(55, 1, 0.1, 2500);
    camera.position.set(0, 3, 0);
    camera.lookAt(0, 0, 20);
    camera.updateMatrixWorld();
    const reflection = new PlanarReflection();
    reflection.aim(camera, 0);
    const depth = (y: number) => new THREE.Vector3(0, y, 15).project(reflection.camera).z;
    // Above the water: inside the depth range. Below it: in front of the near plane.
    expect(Math.abs(depth(1))).toBeLessThan(1);
    expect(depth(-1)).toBeLessThan(-1);
  });
});
