import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { InstancedLayer, modelDetail, pickLod, SHADOW_PROXY_LAYER } from '../src/world/InstancedLayer';

describe('Level of detail', () => {
  const limits = [30, Infinity];

  it('depends on distance, with nothing past the draw distance', () => {
    expect([5, 29, 31, 79, 81].map((d) => pickLod(d, limits, 80))).toEqual([0, 0, 1, 1, -1]);
  });

  it('only switches once clearly past a limit', () => {
    expect(pickLod(31, limits, 80, 0)).toBe(0);
    expect(pickLod(33, limits, 80, 0)).toBe(1);
    expect(pickLod(29, limits, 80, 1)).toBe(1);
    expect(pickLod(27, limits, 80, 1)).toBe(0);
    expect(pickLod(82, limits, 80, 1)).toBe(1);
    expect(pickLod(90, limits, 80, 1)).toBe(-1);
  });
});

describe('InstancedLayer', () => {
  const part = () => ({ geometry: new THREE.BoxGeometry(), material: new THREE.MeshBasicMaterial() });
  // A row of trees every 4 m, 0 to 96 m.
  const items = Array.from({ length: 25 }, (_, i) => ({ x: i * 4 + 0.5, y: 0, z: 1, rot: 0, scale: 1 }));
  const build = () => {
    const model = { lods: [{ parts: [part()], maxDistance: 30 }, { parts: [part()], maxDistance: Infinity }] };
    const layer = new InstancedLayer(model, items, { chunkSize: 32, drawDistance: 80, castShadow: true, shadowLod: 1 });
    const meshes = layer.group.children as THREE.InstancedMesh[];
    const count = (test: (m: THREE.InstancedMesh) => boolean) => meshes.filter((m) => m.visible && test(m)).reduce((n, m) => n + m.count, 0);
    const proxy = (m: THREE.InstancedMesh) => m.layers.mask === 1 << SHADOW_PROXY_LAYER;
    return {
      layer,
      near: () => count((m) => !proxy(m) && m.geometry === model.lods[0].parts[0].geometry),
      far: () => count((m) => !proxy(m) && m.geometry === model.lods[1].parts[0].geometry),
      shadows: () => count(proxy),
    };
  };

  it('gives each tree its own detail, even within one chunk', () => {
    const { layer, near, far, shadows } = build();
    layer.update(new THREE.Vector3(0, 5, 1));
    expect(near()).toBe(8); // up to 30 m
    expect(near() + far()).toBe(20); // up to 80 m
    expect(shadows()).toBe(20);
  });

  it('draws every tree in range exactly once wherever the camera goes', () => {
    const { layer, near, far, shadows } = build();
    for (let x = -40; x < 140; x += 1.7) {
      layer.update(new THREE.Vector3(x, 5, 1));
      const sure = items.filter((i) => Math.abs(i.x - x) < 80 * 0.93 - 2).length;
      const possible = items.filter((i) => Math.abs(i.x - x) < 80 * 1.07 + 2).length;
      expect(near() + far()).toBeGreaterThanOrEqual(sure);
      expect(near() + far()).toBeLessThanOrEqual(possible);
      expect(shadows()).toBe(near() + far());
    }
  });

  it('drops felled trees and follows the quality setting', () => {
    const { layer, near, far } = build();
    const camera = new THREE.Vector3(0, 5, 1);
    layer.update(camera);
    const before = near() + far();
    layer.setVisible(1, false);
    layer.update(camera);
    expect(near() + far()).toBe(before - 1);
    modelDetail.scale = 0.5;
    try {
      layer.update(camera); // without moving
      expect(near()).toBeLessThan(6);
    } finally {
      modelDetail.scale = 1;
    }
  });
});
