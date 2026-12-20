import { describe, expect, it } from 'vitest';
import { CONFIG } from '../src/config';
import { NODES } from '../src/content/nodes';
import { modelIndexFor } from '../src/modules/resources/renderers';
import { generateIsland } from '../src/world/IslandGenerator';
import { buildTerrainMesh } from '../src/world/TerrainMesh';

const SEEDS = [1, 7, 42, 1337, 98765, 2026, 31337, 424242, 8675309, 123456789];

describe('Resource model variants', () => {
  it('give each tree a fixed model, roughly in the weighted share', () => {
    const def = NODES.find((d) => d.id === 'hardwood_tree')!;
    expect(def.models?.length).toBeGreaterThan(1);
    const trees = generateIsland(1337, NODES, CONFIG.world).nodes.filter((n) => n.type === def.id);
    const picks = trees.map((n) => modelIndexFor(def, n.x, n.z));
    expect(trees.map((n) => modelIndexFor(def, n.x, n.z))).toEqual(picks);
    const total = def.models!.reduce((sum, m) => sum + (m.weight ?? 1), 0);
    def.models!.forEach((m, i) => {
      const share = picks.filter((k) => k === i).length / picks.length;
      expect(Math.abs(share - (m.weight ?? 1) / total)).toBeLessThan(0.15);
    });
  });
});

describe('Island generation', () => {
  it('puts coastal rocks at the waterline, away from the start and from resources', () => {
    for (const seed of SEEDS.slice(0, 4)) {
      const island = generateIsland(seed, NODES, CONFIG.world);
      expect(island.coastRocks.length).toBeGreaterThan(0);
      for (const r of island.coastRocks) {
        expect(r.y).toBeGreaterThanOrEqual(-0.7);
        expect(r.y).toBeLessThanOrEqual(0.1);
        expect(Math.hypot(r.x - island.spawn.x, r.z - island.spawn.z)).toBeGreaterThanOrEqual(35);
        for (const n of island.nodes) expect(Math.hypot(r.x - n.x, r.z - n.z)).toBeGreaterThanOrEqual(8);
      }
    }
  });

  it('places resources added later without moving existing ones', () => {
    const early = NODES.filter((d) => !d.spawn.late);
    expect(early.length).toBeLessThan(NODES.length);
    for (const seed of SEEDS.slice(0, 4)) {
      const before = generateIsland(seed, early, CONFIG.world).nodes;
      const after = generateIsland(seed, NODES, CONFIG.world).nodes;
      // Same nodes, same order (node ids are indices, which saves rely on).
      expect(after.slice(0, before.length)).toEqual(before);
      expect(after.length).toBeGreaterThan(before.length);
    }
  });

  it('is deterministic for a seed', () => {
    const a = generateIsland(1337, NODES, CONFIG.world);
    const b = generateIsland(1337, NODES, CONFIG.world);
    expect(a.spawn).toEqual(b.spawn);
    expect(a.nodes.length).toBe(b.nodes.length);
    expect(a.heightfield.heights[12345]).toBe(b.heightfield.heights[12345]);
  });

  for (const seed of SEEDS) {
    it(`seed ${seed}: playable island`, () => {
      const isl = generateIsland(seed, NODES, CONFIG.world);
      const hf = isl.heightfield;

      // Spawn on dry beach, above high tide.
      const spawnH = hf.heightAt(isl.spawn.x, isl.spawn.z);
      expect(spawnH).toBeGreaterThan(CONFIG.time.tideAmplitude);
      expect(spawnH).toBeLessThan(3.5);

      // Spring inland, pool below its rim.
      expect(isl.spring.surfaceY).toBeGreaterThan(2);
      expect(hf.heightAt(isl.spring.x, isl.spring.z)).toBeLessThan(isl.spring.surfaceY);

      // Every node type appears, and starter resources are near the spawn.
      const counts = new Map<string, number>();
      isl.nodes.forEach((n) => counts.set(n.type, (counts.get(n.type) ?? 0) + 1));
      for (const def of NODES) {
        expect(counts.get(def.id) ?? 0, def.id).toBeGreaterThan(def.spawn.at ? 0 : Math.min(5, def.spawn.count * 0.3));
      }
      for (const def of NODES.filter((d) => d.spawn.nearSpawn)) {
        const near = isl.nodes.filter((n) => n.type === def.id && Math.hypot(n.x - isl.spawn.x, n.z - isl.spawn.z) <= def.spawn.nearSpawn!.radius * 1.5);
        expect(near.length, `${def.id} near spawn`).toBeGreaterThanOrEqual(Math.min(2, def.spawn.nearSpawn!.count));
      }

      // Tide pools sit in the intertidal zone so tides matter.
      for (const n of isl.nodes.filter((n) => n.type === 'shellfish')) {
        expect(n.y).toBeGreaterThan(-CONFIG.time.tideAmplitude - 0.1);
        expect(n.y).toBeLessThan(CONFIG.time.tideAmplitude);
      }

      // Heights are finite and the open ocean surrounds the island.
      expect(hf.heights.every(Number.isFinite)).toBe(true);
      expect(hf.heightAt(hf.half - 2, 0)).toBeLessThan(-2);
    });
  }
});

describe('Terrain mesh', () => {
  it('keeps photo layer weights normalised after blurring biome borders', () => {
    for (const seed of SEEDS.slice(0, 3)) {
      const { mesh } = buildTerrainMesh(generateIsland(seed, NODES, CONFIG.world).heightfield);
      const layers = mesh.geometry.getAttribute('aLayers').array;
      let min = Infinity;
      let max = -Infinity;
      let sumError = 0;
      for (let i = 0; i < layers.length; i += 4) {
        let sum = 0;
        for (let c = 0; c < 4; c++) {
          min = Math.min(min, layers[i + c]);
          max = Math.max(max, layers[i + c]);
          sum += layers[i + c];
        }
        sumError = Math.max(sumError, Math.abs(sum - 1));
      }
      expect(min).toBeGreaterThanOrEqual(0);
      expect(max).toBeLessThanOrEqual(1 + 1e-5);
      expect(sumError).toBeLessThan(1e-5);
    }
  });
});

describe('Undergrowth', () => {
  const build = (seed: number) => generateIsland(seed, NODES, CONFIG.world);

  it('fills the jungle without touching what was there before', () => {
    for (const seed of [1234, 7, 99]) {
      const island = build(seed);
      const plants = island.decor.filter((d) => d.kind === 'undergrowth');
      expect(plants.length).toBeGreaterThan(300);
      expect(plants.length).toBeLessThan(6000);
      const hf = island.heightfield;
      const small = new Set(NODES.filter((d) => !d.collider).map((d) => d.id));
      const pickups = island.nodes.filter((n) => small.has(n.type));
      for (const p of plants) {
        expect(['jungle', 'grass']).toContain(hf.biomeAt(p.x, p.z));
        expect(p.y).toBeGreaterThanOrEqual(1);
        expect(Math.hypot(...p.up!)).toBeCloseTo(1, 5);
        expect(Math.hypot(p.x - island.spawn.x, p.z - island.spawn.z)).toBeGreaterThan(13);
      }
      const nearest = Math.min(...pickups.map((n) => Math.min(...plants.map((p) => Math.hypot(p.x - n.x, p.z - n.z)))));
      expect(nearest).toBeGreaterThan(1.4);
    }
  });

  it('is the same every time for a seed', () => {
    const list = () => build(42).decor.filter((d) => d.kind === 'undergrowth');
    expect(list()).toEqual(list());
  });
});
