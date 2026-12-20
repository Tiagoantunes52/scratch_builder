import { createNoise2D, type NoiseFunction2D } from 'simplex-noise';
import { clamp, lerp, smoothstep } from '../core/math';
import { createRng, hashString, type Rng } from '../core/rng';
import type { Biome, NodeDef, SpawnRule } from '../content/types';
import { BIOME_INDEX, HeightField } from './HeightField';

export interface NodePlacement {
  type: string;
  x: number;
  y: number;
  z: number;
  rot: number;
  scale: number;
}

export type DecorKind = 'fern' | 'flower' | 'shell' | 'pebble' | 'anthurium' | 'reed' | 'shrub' | 'undergrowth';

export interface DecorPlacement {
  kind: DecorKind;
  /** Which variant of the model to use (some decor has several). */
  variant: number;
  x: number;
  y: number;
  z: number;
  rot: number;
  scale: number;
  /** The ground's normal, for things wide enough to need to lie along a slope. */
  up?: [number, number, number];
}

export interface IslandData {
  seed: number;
  heightfield: HeightField;
  spawn: { x: number; z: number; yaw: number };
  spring: { x: number; z: number; surfaceY: number; radius: number };
  peak: { x: number; z: number };
  nodes: NodePlacement[];
  decor: DecorPlacement[];
  /** Big rocky patches at the waterline: scenery you can stand on (not resources). */
  coastRocks: ScenePlacement[];
}

export interface ScenePlacement {
  x: number;
  y: number;
  z: number;
  rot: number;
  scale: number;
}

export interface IslandOptions {
  size: number;
  resolution: number;
  islandRadius: number;
}

const fbm = (noise: NoiseFunction2D, x: number, z: number, octaves: number) => {
  let sum = 0;
  let amp = 1;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += noise(x * freq, z * freq) * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2;
  }
  return sum / norm;
};

/**
 * Pure, deterministic island generation: heights, biomes, spawn point, spring
 * and resource placements. No Three.js here, so it is unit-testable.
 */
export function generateIsland(seed: number, nodeDefs: NodeDef[], opts: IslandOptions): IslandData {
  const sub = (name: string) => createRng(seed ^ hashString(name));
  const nWarp = createNoise2D(sub('warp'));
  const nCoast = createNoise2D(sub('coast'));
  const nHill = createNoise2D(sub('hills'));
  const nSand = createNoise2D(sub('sandbars'));
  const nMoist = createNoise2D(sub('moisture'));
  const nRidge = createNoise2D(sub('ridge'));
  const rng = sub('layout');

  const R = opts.islandRadius;
  const peakAngle = rng() * Math.PI * 2;
  const peak = { x: Math.cos(peakAngle) * R * 0.22, z: Math.sin(peakAngle) * R * 0.22 };

  const rawHeight = (x: number, z: number): number => {
    const wx = fbm(nWarp, x * 0.006, z * 0.006, 2) * 24;
    const wz = fbm(nWarp, x * 0.006 + 31.7, z * 0.006 - 12.1, 2) * 24;
    const r = Math.hypot(x + wx, z + wz) / R + fbm(nCoast, x * 0.013, z * 0.013, 3) * 0.07;

    if (r >= 1.0) {
      // Wide, shallow lagoon shelf with sandbars, then the reef drop-off.
      const shelf = lerp(0, -1.8, Math.pow(smoothstep(1.0, 1.4, r), 0.85));
      const bars = (fbm(nSand, x * 0.025, z * 0.025, 3) * 0.5 + 0.2) * 0.9 * Math.sin(Math.PI * clamp((r - 1.0) / 0.4, 0, 1));
      const drop = smoothstep(1.4, 1.62, r);
      return lerp(shelf + bars, -13, drop);
    }
    if (r >= 0.86) {
      return lerp(1.6, 0, smoothstep(0.86, 1.0, r));
    }
    const t = (0.86 - r) / 0.86; // 0 at the back of the beach, 1 at the centre
    const inland = smoothstep(0, 0.35, t);
    const hills = (fbm(nHill, x * 0.018, z * 0.018, 4) * 0.5 + 0.5) * 9 * inland;
    const pd = Math.hypot(x - peak.x, z - peak.z);
    const mountain = 20 * Math.exp(-(pd * pd) / (2 * 30 * 30)) * inland;
    const ridges = Math.abs(fbm(nRidge, x * 0.04, z * 0.04, 3)) * 4 * smoothstep(8, 22, mountain + hills);
    return 1.6 + Math.pow(t, 1.25) * 7 + hills + mountain + ridges;
  };

  const res = opts.resolution;
  const verts = res + 1;
  const cell = opts.size / res;
  const half = opts.size / 2;
  const heights = new Float32Array(verts * verts);
  for (let iz = 0; iz < verts; iz++) {
    for (let ix = 0; ix < verts; ix++) {
      heights[iz * verts + ix] = rawHeight(-half + ix * cell, -half + iz * cell);
    }
  }
  const hf = new HeightField(opts.size, res, heights);

  // --- Spawn: a gentle stretch of beach on the side away from the mountain.
  const spawn = findSpawn(hf, rng, peakAngle + Math.PI);

  // --- Spring: a flat inland spot, flattened and carved into a small pool.
  const spring = placeSpring(hf, rng, spawn);

  classifyBiomes(hf, nMoist);

  // --- Resource nodes, driven by each node's spawn rule.
  const nodes = placeNodes(hf, nodeDefs, sub, spawn, spring);
  const decor = placeDecor(hf, sub('decor'), spring);
  // Own random stream, after everything else: adding these moved nothing.
  const coastRocks = placeCoastRocks(hf, sub('coastRocks'), spawn, nodes);
  // Its own stream again. Only visual, and it keeps away from what can be picked up.
  const small = new Set(nodeDefs.filter((d) => !d.collider).map((d) => d.id));
  decor.push(...placeUndergrowth(hf, sub('undergrowth'), nodes.filter((n) => small.has(n.type)), spring, spawn));

  return { seed, heightfield: hf, spawn, spring, peak, nodes, decor, coastRocks };
}

function findSpawn(hf: HeightField, rng: Rng, preferredAngle: number) {
  for (let attempt = 0; attempt < 72; attempt++) {
    const spread = (attempt / 72) * Math.PI; // widen the search gradually
    const angle = preferredAngle + (rng() * 2 - 1) * (0.4 + spread);
    const dx = Math.cos(angle);
    const dz = Math.sin(angle);
    // March outward until we cross from land into water, then step back onto the beach.
    let prevX = 0;
    let prevZ = 0;
    for (let d = 10; d < hf.half - 5; d += 1) {
      const x = dx * d;
      const z = dz * d;
      if (hf.heightAt(x, z) < 1.1) {
        prevX = dx * (d - 3);
        prevZ = dz * (d - 3);
        const h = hf.heightAt(prevX, prevZ);
        if (h > 0.9 && h < 3 && hf.slopeAt(prevX, prevZ) < 0.25) {
          // Face inland so the player sees the island first.
          return { x: prevX, z: prevZ, yaw: Math.atan2(-dx, -dz) };
        }
        break;
      }
    }
  }
  // Fallback: anywhere above water near the centre.
  return { x: 0, z: 0, yaw: 0 };
}

function placeSpring(hf: HeightField, rng: Rng, spawn: { x: number; z: number }) {
  let best: { x: number; z: number; score: number } | null = null;
  for (let i = 0; i < 4000; i++) {
    const x = (rng() * 2 - 1) * hf.half * 0.6;
    const z = (rng() * 2 - 1) * hf.half * 0.6;
    const h = hf.heightAt(x, z);
    if (h < 3.5 || h > 11) continue;
    const dist = Math.hypot(x - spawn.x, z - spawn.z);
    if (dist < 40 || dist > 110) continue;
    // Prefer flat ground; a little randomness so it isn't always the flattest spot.
    let slope = 0;
    for (let a = 0; a < 6; a++) {
      const ang = (a / 6) * Math.PI * 2;
      slope = Math.max(slope, hf.slopeAt(x + Math.cos(ang) * 4, z + Math.sin(ang) * 4));
    }
    const score = slope + rng() * 0.05;
    if (!best || score < best.score) best = { x, z, score };
  }
  const x = best?.x ?? spawn.x * 0.5;
  const z = best?.z ?? spawn.z * 0.5;
  const centre = hf.heightAt(x, z);
  const radius = 3.2;
  const flatten = 7;
  const g0x = Math.floor((x - flatten - 1 + hf.half) / hf.cell);
  const g1x = Math.ceil((x + flatten + 1 + hf.half) / hf.cell);
  const g0z = Math.floor((z - flatten - 1 + hf.half) / hf.cell);
  const g1z = Math.ceil((z + flatten + 1 + hf.half) / hf.cell);
  for (let iz = Math.max(0, g0z); iz <= Math.min(hf.res, g1z); iz++) {
    for (let ix = Math.max(0, g0x); ix <= Math.min(hf.res, g1x); ix++) {
      const d = Math.hypot(hf.vertexX(ix) - x, hf.vertexZ(iz) - z);
      const i = hf.index(ix, iz);
      // Blend toward a flat shelf, then carve a bowl in the middle.
      const flat = 1 - smoothstep(flatten * 0.55, flatten, d);
      let h = lerp(hf.heights[i], centre, flat);
      h -= 1.0 * (1 - smoothstep(radius * 0.35, radius, d));
      hf.heights[i] = h;
    }
  }
  return { x, z, surfaceY: centre - 0.25, radius: radius - 0.5 };
}

function classifyBiomes(hf: HeightField, nMoist: NoiseFunction2D) {
  for (let iz = 0; iz <= hf.res; iz++) {
    for (let ix = 0; ix <= hf.res; ix++) {
      const x = hf.vertexX(ix);
      const z = hf.vertexZ(iz);
      const h = hf.get(ix, iz);
      const slope = hf.slopeAt(x, z);
      const moisture = nMoist(x * 0.012, z * 0.012) * 0.6 + nMoist(x * 0.05, z * 0.05) * 0.2;
      let b: Biome;
      if (h < -2.2) b = 'deep';
      else if (h < 0) b = 'shallows';
      else if (h < 2.0) b = 'beach';
      else if (h > 15.5 + moisture * 5 || slope > 0.95) b = 'rock';
      else if (moisture > -0.05 && h > 3) b = 'jungle';
      else b = 'grass';
      hf.biomes[hf.index(ix, iz)] = BIOME_INDEX[b];
    }
  }
}

class SpacingGrid {
  private cells = new Map<string, Array<{ x: number; z: number }>>();
  constructor(private readonly size: number) {}
  private key(cx: number, cz: number) {
    return `${cx},${cz}`;
  }
  add(x: number, z: number) {
    const k = this.key(Math.floor(x / this.size), Math.floor(z / this.size));
    let list = this.cells.get(k);
    if (!list) this.cells.set(k, (list = []));
    list.push({ x, z });
  }
  isFree(x: number, z: number, radius: number): boolean {
    const r = Math.ceil(radius / this.size);
    const cx = Math.floor(x / this.size);
    const cz = Math.floor(z / this.size);
    for (let dz = -r; dz <= r; dz++) {
      for (let dx = -r; dx <= r; dx++) {
        for (const p of this.cells.get(this.key(cx + dx, cz + dz)) ?? []) {
          if (Math.hypot(p.x - x, p.z - z) < radius) return false;
        }
      }
    }
    return true;
  }
}

function fitsRule(hf: HeightField, rule: SpawnRule, x: number, z: number): boolean {
  if (!hf.inBounds(x, z, 4)) return false;
  const h = hf.heightAt(x, z);
  if (rule.height && (h < rule.height[0] || h > rule.height[1])) return false;
  if (rule.biomes && !rule.biomes.includes(hf.biomeAt(x, z))) return false;
  if (hf.slopeAt(x, z) > (rule.maxSlope ?? 0.9)) return false;
  return true;
}

function placeNodes(
  hf: HeightField,
  defs: NodeDef[],
  sub: (name: string) => Rng,
  spawn: { x: number; z: number },
  spring: { x: number; z: number; surfaceY: number; radius: number },
): NodePlacement[] {
  const out: NodePlacement[] = [];
  const grid = new SpacingGrid(4);
  // Keep the spawn point and the spring pool clear.
  const blocked = (x: number, z: number) =>
    Math.hypot(x - spawn.x, z - spawn.z) < 2.5 || Math.hypot(x - spring.x, z - spring.z) < spring.radius + 2.5;

  // Special placements first.
  for (const def of defs) {
    if (def.spawn.at === 'spring') {
      const x = spring.x + spring.radius + 0.6;
      out.push({ type: def.id, x, y: hf.heightAt(x, spring.z), z: spring.z, rot: 0, scale: 1 });
    }
  }

  const scatter = (group: NodeDef[], rng: Rng) => {
    const add = (def: NodeDef, x: number, z: number) => {
      const [s0, s1] = def.scale ?? [1, 1];
      out.push({ type: def.id, x, y: hf.heightAt(x, z), z, rot: rng() * Math.PI * 2, scale: s0 + (s1 - s0) * rng() });
      grid.add(x, z);
    };

    // Guaranteed placements around the start so the first minutes flow well.
    for (const def of group) {
      const near = def.spawn.nearSpawn;
      if (!near) continue;
      let placed = 0;
      const perRing = near.count * 120;
      for (let attempt = 0; attempt < perRing * 4 && placed < near.count; attempt++) {
        // Widen the search if the area around the spawn has no suitable ground.
        const radius = near.radius * (1 + Math.floor(attempt / perRing) * 0.5);
        const a = rng() * Math.PI * 2;
        const d = 3 + rng() * (radius - 3);
        const x = spawn.x + Math.cos(a) * d;
        const z = spawn.z + Math.sin(a) * d;
        if (blocked(x, z) || !fitsRule(hf, def.spawn, x, z)) continue;
        if (!grid.isFree(x, z, def.spawn.minSpacing ?? 1.5)) continue;
        add(def, x, z);
        placed++;
      }
    }

    // Scatter the rest across the island. Bigger spacing first so they get room.
    const ordered = [...group].sort((a, b) => (b.spawn.minSpacing ?? 1.5) - (a.spawn.minSpacing ?? 1.5));
    for (const def of ordered) {
      const already = out.filter((n) => n.type === def.id).length;
      let placed = already;
      const extent = hf.half - 6;
      for (let attempt = 0; attempt < def.spawn.count * 80 && placed < def.spawn.count; attempt++) {
        const x = (rng() * 2 - 1) * extent;
        const z = (rng() * 2 - 1) * extent;
        if (blocked(x, z) || !fitsRule(hf, def.spawn, x, z)) continue;
        if (!grid.isFree(x, z, def.spawn.minSpacing ?? 1.5)) continue;
        add(def, x, z);
        placed++;
      }
    }
  };

  const scattered = defs.filter((d) => !d.spawn.at);
  scatter(
    scattered.filter((d) => !d.spawn.late),
    sub('nodes'),
  );
  // Resources added later come after everything else, each with its own
  // random numbers, so earlier placements (and saved node ids) never shift.
  for (const def of scattered.filter((d) => d.spawn.late)) scatter([def], sub(`nodes:${def.id}`));
  return out;
}

/**
 * A few rocky patches half-sunk at the waterline around the island, away from
 * the starting beach and from resources (so nothing ends up inside a rock).
 */
function placeCoastRocks(hf: HeightField, rng: Rng, spawn: { x: number; z: number }, nodes: NodePlacement[]): ScenePlacement[] {
  const out: ScenePlacement[] = [];
  const extent = hf.half - 10;
  for (let attempt = 0; attempt < 6000 && out.length < 6; attempt++) {
    const x = (rng() * 2 - 1) * extent;
    const z = (rng() * 2 - 1) * extent;
    const rot = rng() * Math.PI * 2;
    const scale = 0.85 + rng() * 0.4;
    // Right at the waterline: half on the sand, half in the shallows. (The scan
    // is a surface with no underside, so in deeper water it would only show as
    // a sunken shelf.)
    const h = hf.heightAt(x, z);
    if (h < -0.4 || h > 0.3) continue;
    if (Math.hypot(x - spawn.x, z - spawn.z) < 35) continue;
    if (out.some((r) => Math.hypot(r.x - x, r.z - z) < 45)) continue;
    if (nodes.some((n) => Math.hypot(n.x - x, n.z - z) < 8)) continue;
    // Sunk a little so its cut edges are buried and only the rocks show.
    out.push({ x, y: h - 0.25, z, rot, scale });
  }
  return out;
}

function placeDecor(hf: HeightField, rng: Rng, spring: { x: number; z: number; radius: number }): DecorPlacement[] {
  const out: DecorPlacement[] = [];
  const want: Array<{ kind: DecorKind; count: number; biomes: Biome[]; scale: [number, number]; variants?: number; clump?: number }> = [
    { kind: 'fern', count: 1900, biomes: ['jungle'], scale: [0.6, 1.4], variants: 4, clump: 0.75 },
    { kind: 'flower', count: 350, biomes: ['grass'], scale: [0.7, 1.1], clump: 0.6 },
    { kind: 'shell', count: 260, biomes: ['beach'], scale: [0.7, 1.3] },
    { kind: 'pebble', count: 500, biomes: ['beach', 'rock', 'shallows'], scale: [0.5, 1.4] },
    { kind: 'anthurium', count: 650, biomes: ['jungle'], scale: [0.7, 1.4], variants: 3, clump: 0.6 },
    { kind: 'shrub', count: 110, biomes: ['jungle'], scale: [0.6, 1.1], variants: 2, clump: 0.3 },
  ];
  const extent = hf.half - 6;
  for (const w of want) {
    let placed = 0;
    let last: { x: number; z: number } | null = null;
    for (let attempt = 0; attempt < w.count * 12 && placed < w.count; attempt++) {
      // `clump`: the chance to grow next to the previous one, as real plants do.
      const beside = last && rng() < (w.clump ?? 0) ? last : null;
      const x: number = beside ? beside.x + (rng() * 2 - 1) * 2.4 : (rng() * 2 - 1) * extent;
      const z: number = beside ? beside.z + (rng() * 2 - 1) * 2.4 : (rng() * 2 - 1) * extent;
      if (!w.biomes.includes(hf.biomeAt(x, z))) continue;
      if (Math.hypot(x - spring.x, z - spring.z) < spring.radius + 0.5) continue;
      const y = hf.heightAt(x, z);
      if (w.kind === 'pebble' && y < -1.2) continue;
      if (w.kind !== 'pebble' && y < 0.6) continue;
      const rot = rng() * Math.PI * 2;
      const scale = w.scale[0] + (w.scale[1] - w.scale[0]) * rng();
      const variant = w.variants ? Math.floor(rng() * w.variants) : 0;
      out.push({ kind: w.kind, variant, x, y, z, rot, scale });
      last = { x, z };
      placed++;
    }
  }
  placePondDecor(hf, rng, spring, out);
  return out;
}

/** Kinds of undergrowth (see `undergrowth#…` in assets/bindings.ts) and how common each is. */
const UNDERGROWTH = [0.3, 0.2, 0.26, 0.13, 0.11];
/** Distance between patches, in metres: they're about 2.5 m across, so they just touch. */
const UNDERGROWTH_STEP = 2.15;

/**
 * Patches of small plants covering the jungle floor, with clearings to walk
 * through, thinning out into the grass. `keepClear` are things to pick up:
 * they must stay easy to find.
 */
export function placeUndergrowth(
  hf: HeightField,
  rng: Rng,
  keepClear: Array<{ x: number; z: number }>,
  spring: { x: number; z: number; radius: number },
  spawn: { x: number; z: number },
): DecorPlacement[] {
  const out: DecorPlacement[] = [];
  const clearings = createNoise2D(rng);
  const kinds = createNoise2D(rng);
  const taken = new Set<string>();
  const cell = (v: number) => Math.round(v / 1.5);
  for (const n of keepClear) for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) taken.add(`${cell(n.x) + i},${cell(n.z) + j}`);
  const extent = hf.half - 6;
  for (let gz = -extent; gz < extent; gz += UNDERGROWTH_STEP) {
    for (let gx = -extent; gx < extent; gx += UNDERGROWTH_STEP) {
      // Use up the same random numbers whatever the spot, so one change doesn't move everything after it.
      const r = [rng(), rng(), rng(), rng(), rng(), rng()];
      const x = gx + (r[0] - 0.5) * 1.5;
      const z = gz + (r[1] - 0.5) * 1.5;
      const biome = hf.biomeAt(x, z);
      if (biome !== 'jungle' && biome !== 'grass') continue;
      const thick = clearings(x * 0.045, z * 0.045) * 0.7 + clearings(x * 0.14 + 40, z * 0.14) * 0.3;
      if (biome === 'jungle' ? thick < -0.22 : thick < 0.5) continue;
      const slope = hf.slopeAt(x, z);
      if (slope > 0.75 || hf.heightAt(x, z) < 1) continue;
      if (taken.has(`${cell(x)},${cell(z)}`)) continue;
      if (Math.hypot(x - spring.x, z - spring.z) < spring.radius + 4) continue;
      if (Math.hypot(x - spawn.x, z - spawn.z) < 14) continue;
      // Neighbours tend to be of one kind.
      let pick = (r[2] * 0.55 + (kinds(x * 0.08, z * 0.08) * 0.5 + 0.5) * 0.45) * 0.999;
      let variant = 0;
      while (variant < UNDERGROWTH.length - 1 && (pick -= UNDERGROWTH[variant]) > 0) variant++;
      const e = 1;
      const dx = (hf.heightAt(x + e, z) - hf.heightAt(x - e, z)) / 2;
      const dz = (hf.heightAt(x, z + e) - hf.heightAt(x, z - e)) / 2;
      const len = Math.hypot(dx, 1, dz);
      out.push({ kind: 'undergrowth', variant, x, y: hf.heightAt(x, z), z, rot: r[3] * Math.PI * 2, scale: 0.75 + r[4] * 0.5, up: [-dx / len, 1 / len, -dz / len] });
    }
  }
  // Any first part of the list is spread evenly over the island, so drawing fewer just thins it out.
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * Reeds crowding the water's edge (thickest right at the waterline) and a few
 * small trees a little further back. The side with the drinking spot stays
 * clear so the player can reach it.
 */
function placePondDecor(hf: HeightField, rng: Rng, spring: { x: number; z: number; radius: number }, out: DecorPlacement[]) {
  const drinkX = spring.x + spring.radius + 0.6;
  const nearDrink = (x: number, z: number, r: number) => Math.hypot(x - drinkX, z - spring.z) < r;
  for (let i = 0; i < 240; i++) {
    const a = rng() * Math.PI * 2;
    const d = spring.radius - 0.5 + 3.3 * Math.pow(rng(), 1.8);
    const x = spring.x + Math.cos(a) * d;
    const z = spring.z + Math.sin(a) * d;
    const rot = rng() * Math.PI * 2;
    const scale = 0.8 + rng() * 0.7;
    const variant = rng() < 0.45 ? 0 : 1;
    if (nearDrink(x, z, 1.6)) continue;
    out.push({ kind: 'reed', variant, x, y: hf.heightAt(x, z), z, rot, scale });
  }
  const shrubs = 7;
  for (let i = 0; i < shrubs; i++) {
    const a = ((i + 0.5) / shrubs) * Math.PI * 2 + (rng() - 0.5) * 0.5;
    const d = spring.radius + 2.6 + rng() * 3.4;
    const x = spring.x + Math.cos(a) * d;
    const z = spring.z + Math.sin(a) * d;
    const rot = rng() * Math.PI * 2;
    const scale = 0.8 + rng() * 0.45;
    const variant = rng() < 0.5 ? 0 : 1;
    if (nearDrink(x, z, 3)) continue;
    out.push({ kind: 'shrub', variant, x, y: hf.heightAt(x, z), z, rot, scale });
  }
}
