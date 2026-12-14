import * as THREE from 'three';
import { lerp } from '../../core/math';
import { createRng, type Rng } from '../../core/rng';
import { beam, merge, paint, paintGradient, place, triangles } from './util';

/**
 * Procedural placeholder models for resource nodes and ground decoration.
 * Each returns one geometry with vertex colours, origin at ground level.
 * An art pass can replace any key with a loaded glTF model.
 */

interface FrondOpts {
  length: number;
  width: number;
  lift: number;
  droop: number;
  segments?: number;
  color: THREE.ColorRepresentation;
}

/** A drooping, slightly folded leaf with jagged edges (palm frond, fern). */
function frond(base: THREE.Vector3, angle: number, o: FrondOpts, rng: Rng): THREE.BufferGeometry {
  const segs = o.segments ?? 8;
  const dir = new THREE.Vector3(Math.cos(angle), 0, Math.sin(angle));
  const side = new THREE.Vector3(-dir.z, 0, dir.x);
  const centre = (s: number) =>
    base.clone().addScaledVector(dir, o.length * s).add(new THREE.Vector3(0, o.lift * s - o.droop * s * s, 0));
  const width = (s: number, k: number) => o.width * Math.sin(Math.PI * Math.min(1, s * 1.05)) * (k % 2 ? 1 : 0.7);
  const pos: number[] = [];
  const push = (...vs: THREE.Vector3[]) => vs.forEach((v) => pos.push(v.x, v.y, v.z));
  for (let k = 0; k < segs; k++) {
    const s0 = k / segs;
    const s1 = (k + 1) / segs;
    const c0 = centre(s0);
    const c1 = centre(s1);
    const w0 = width(s0, k);
    const w1 = width(s1, k + 1);
    const fold0 = new THREE.Vector3(0, -0.25 * w0, 0);
    const fold1 = new THREE.Vector3(0, -0.25 * w1, 0);
    const l0 = c0.clone().addScaledVector(side, w0).add(fold0);
    const l1 = c1.clone().addScaledVector(side, w1).add(fold1);
    const r0 = c0.clone().addScaledVector(side, -w0).add(fold0);
    const r1 = c1.clone().addScaledVector(side, -w1).add(fold1);
    push(c0, l0, c1, l0, l1, c1, c0, c1, r0, r0, c1, r1);
  }
  return paint(triangles(pos), o.color, 0.12, rng);
}

function palm(): THREE.BufferGeometry {
  const rng = createRng(101);
  const parts: THREE.BufferGeometry[] = [];
  const H = 6.4;
  const lean = 1.4;
  const segs = 9;
  const pt = (t: number) => new THREE.Vector3(lean * t * t, H * t, 0);
  for (let i = 0; i < segs; i++) {
    const t0 = i / segs;
    const t1 = (i + 1) / segs;
    const r0 = lerp(0.24, 0.14, t0);
    const r1 = lerp(0.24, 0.14, t1) * 1.12; // slight bulge gives the ringed look
    parts.push(paint(beam(pt(t0), pt(t1 + 0.01), r0, r1, 7), i % 2 ? '#8d6e4b' : '#76593b', 0.05, rng));
  }
  const top = pt(1);
  parts.push(paint(place(new THREE.IcosahedronGeometry(0.28, 0), [top.x, top.y, top.z]), '#5f6b2e', 0.08, rng));
  const fronds = 9;
  for (let i = 0; i < fronds; i++) {
    const a = (i / fronds) * Math.PI * 2 + rng() * 0.35;
    parts.push(
      frond(top, a, { length: 2.7 + rng() * 0.8, width: 0.45, lift: 0.8 + rng() * 0.5, droop: 2.2 + rng() * 0.7, color: rng() < 0.5 ? '#3f8a35' : '#4d9a3c' }, rng),
    );
  }
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + 0.4;
    parts.push(paint(place(new THREE.IcosahedronGeometry(0.15, 0), [top.x + Math.cos(a) * 0.24, top.y - 0.28, top.z + Math.sin(a) * 0.24]), '#5a4a22', 0.12, rng));
  }
  return merge(parts);
}

function hardwood(): THREE.BufferGeometry {
  const rng = createRng(202);
  const parts: THREE.BufferGeometry[] = [];
  parts.push(paint(beam(new THREE.Vector3(0, -0.2, 0), new THREE.Vector3(0.1, 4.4, 0), 0.42, 0.26, 7), '#5e4632', 0.06, rng));
  // Buttress roots
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + 0.3;
    parts.push(paint(beam(new THREE.Vector3(Math.cos(a) * 0.75, -0.1, Math.sin(a) * 0.75), new THREE.Vector3(0, 1.1, 0), 0.12, 0.08, 5), '#56402d', 0.06, rng));
  }
  const branches: Array<[number, number, number]> = [
    [1.4, 5.2, 0.4],
    [-1.1, 5.5, -0.6],
    [0.2, 5.8, 1.2],
  ];
  for (const b of branches) {
    parts.push(paint(beam(new THREE.Vector3(0.05, 3.6, 0), new THREE.Vector3(...b), 0.14, 0.07, 5), '#5e4632', 0.06, rng));
  }
  const blobs: Array<[number, number, number, number]> = [
    [0, 6.4, 0, 2.1],
    [1.5, 5.6, 0.5, 1.6],
    [-1.3, 5.8, -0.7, 1.7],
    [0.3, 5.7, 1.5, 1.5],
    [-0.4, 7.4, 0.2, 1.4],
    [0.9, 6.9, -1.1, 1.3],
  ];
  const greens = ['#2f6b2a', '#3a7d31', '#285a24', '#357330'];
  blobs.forEach(([x, y, z, r], i) => {
    parts.push(paint(place(new THREE.IcosahedronGeometry(r, 1), [x, y, z], [rng(), rng(), 0], [1, 0.78, 1]), greens[i % greens.length], 0.1, rng));
  });
  return merge(parts);
}

/** Slender trunk with a skirt of dead leaves and a tuft of strap leaves on top. */
function cabbageTree(): THREE.BufferGeometry {
  const rng = createRng(404);
  const parts: THREE.BufferGeometry[] = [];
  const top = new THREE.Vector3(0.25, 3.5, 0.1);
  parts.push(paint(beam(new THREE.Vector3(0, -0.1, 0), top, 0.15, 0.1, 6), '#7a6450', 0.06, rng));
  // Dead leaves hanging under the crown.
  for (let i = 0; i < 14; i++) {
    const a = (i / 14) * Math.PI * 2 + rng() * 0.4;
    const base = top.clone().add(new THREE.Vector3(0, -0.15, 0));
    parts.push(frond(base, a, { length: 0.5, width: 0.05, lift: -0.1, droop: 0.9, segments: 3, color: '#9b8358' }, rng));
  }
  // Green strap leaves, from upright to arching out.
  for (let i = 0; i < 26; i++) {
    const a = rng() * Math.PI * 2;
    const up = 0.6 + rng() * 1.0;
    parts.push(frond(top, a, { length: 0.9 + rng() * 0.4, width: 0.06, lift: up, droop: 0.5 + rng() * 0.4, segments: 4, color: rng() < 0.5 ? '#4f7a3a' : '#5d8a44' }, rng));
  }
  return merge(parts);
}

/** Sisal-like rosette — the island's fiber plant. */
function bush(): THREE.BufferGeometry {
  const rng = createRng(303);
  const pos: number[] = [];
  const blades = 16;
  for (let i = 0; i < blades; i++) {
    const a = (i / blades) * Math.PI * 2 + rng() * 0.3;
    const elev = 0.55 + rng() * 0.75;
    const len = 0.8 + rng() * 0.45;
    const dir = new THREE.Vector3(Math.cos(a) * Math.cos(elev), Math.sin(elev), Math.sin(a) * Math.cos(elev));
    const side = new THREE.Vector3(-Math.sin(a), 0, Math.cos(a)).multiplyScalar(0.07);
    const base = new THREE.Vector3(Math.cos(a) * 0.05, 0.02, Math.sin(a) * 0.05);
    const mid = base.clone().addScaledVector(dir, len * 0.3);
    const tip = base.clone().addScaledVector(dir, len).add(new THREE.Vector3(0, -0.08, 0));
    const l = mid.clone().add(side);
    const r = mid.clone().sub(side);
    pos.push(base.x, base.y, base.z, l.x, l.y, l.z, r.x, r.y, r.z);
    pos.push(l.x, l.y, l.z, tip.x, tip.y, tip.z, r.x, r.y, r.z);
  }
  return paintGradient(triangles(pos), '#3f6b45', '#8fb07a', 0.08, rng);
}

function stone(): THREE.BufferGeometry {
  return paint(place(new THREE.DodecahedronGeometry(0.22, 0), [0, 0.07, 0], [0.3, 0.5, 0], [1.1, 0.62, 0.9]), '#8f8b84', 0.08);
}

function sticks(): THREE.BufferGeometry {
  const rng = createRng(404);
  return merge([
    paint(beam(new THREE.Vector3(-0.55, 0.05, -0.1), new THREE.Vector3(0.6, 0.06, 0.12), 0.05, 0.035, 5), '#9c8466', 0.06, rng),
    paint(beam(new THREE.Vector3(-0.3, 0.06, 0.3), new THREE.Vector3(0.4, 0.1, -0.28), 0.04, 0.03, 5), '#8b7558', 0.06, rng),
    paint(beam(new THREE.Vector3(0.1, 0.04, -0.4), new THREE.Vector3(-0.15, 0.06, 0.45), 0.035, 0.03, 5), '#a58f70', 0.06, rng),
  ]);
}

function flintRock(): THREE.BufferGeometry {
  const rng = createRng(505);
  const parts = [paint(place(new THREE.IcosahedronGeometry(0.85, 0), [0, 0.35, 0], [0.2, 0.7, 0.1], [1.25, 0.8, 1]), '#7b766f', 0.1, rng)];
  for (let i = 0; i < 7; i++) {
    const a = rng() * Math.PI * 2;
    const y = 0.25 + rng() * 0.5;
    parts.push(paint(place(new THREE.OctahedronGeometry(0.15 + rng() * 0.08, 0), [Math.cos(a) * 0.85, y, Math.sin(a) * 0.7], [rng(), rng(), rng()]), '#2c303a', 0.15, rng));
  }
  return merge(parts);
}

function shellfish(): THREE.BufferGeometry {
  const rng = createRng(606);
  const parts = [paint(place(new THREE.DodecahedronGeometry(0.45, 0), [0, 0.02, 0], [0, 0.4, 0], [1.25, 0.28, 1]), '#5d5a54', 0.08, rng)];
  for (let i = 0; i < 5; i++) {
    const a = rng() * Math.PI * 2;
    const d = 0.15 + rng() * 0.3;
    parts.push(paint(place(new THREE.OctahedronGeometry(0.1, 0), [Math.cos(a) * d, 0.13, Math.sin(a) * d], [0, a, 0], [1.3, 0.45, 0.6]), '#2b3350', 0.1, rng));
  }
  for (let i = 0; i < 3; i++) {
    const a = rng() * Math.PI * 2;
    parts.push(paint(place(new THREE.ConeGeometry(0.07, 0.06, 6), [Math.cos(a) * 0.3, 0.14, Math.sin(a) * 0.3]), '#e9cdb6', 0.08, rng));
  }
  for (let i = 0; i < 4; i++) {
    const a = rng() * Math.PI * 2;
    const b = new THREE.Vector3(Math.cos(a) * 0.4, 0.05, Math.sin(a) * 0.4);
    parts.push(paint(triangles([b.x, b.y, b.z, b.x + 0.05, b.y, b.z, b.x + 0.02, b.y + 0.25, b.z + 0.03]), '#3c6b3a', 0.1, rng));
  }
  return merge(parts);
}

function spring(): THREE.BufferGeometry {
  const rng = createRng(707);
  return merge([
    paint(place(new THREE.DodecahedronGeometry(0.42, 0), [0.25, 0.2, 0.35], [0.3, 0.2, 0]), '#6f7a5f', 0.1, rng),
    paint(place(new THREE.DodecahedronGeometry(0.34, 0), [0.35, 0.18, -0.4], [0.1, 0.8, 0]), '#717a63', 0.1, rng),
    paint(place(new THREE.DodecahedronGeometry(0.5, 0), [0.7, 0.25, 0]), '#66705a', 0.1, rng),
    // Bamboo spout pointing into the pool (towards -x).
    paint(beam(new THREE.Vector3(0.5, 0.62, 0), new THREE.Vector3(-0.6, 0.48, 0), 0.06, 0.055, 6), '#a9b35a', 0.06, rng),
  ]);
}

function fish(): THREE.BufferGeometry {
  const body = paint(place(new THREE.SphereGeometry(0.5, 6, 4), [0, 0, 0], [0, 0, 0], [0.34, 0.09, 0.1]), '#3d5a6b', 0.08);
  const tail = paint(triangles([-0.15, 0, 0, -0.27, 0.06, 0, -0.27, -0.06, 0]), '#35505f', 0.05);
  return merge([body, tail]);
}

// ---- Decoration ----

function grass(): THREE.BufferGeometry {
  const rng = createRng(808);
  const pos: number[] = [];
  for (let i = 0; i < 7; i++) {
    const a = rng() * Math.PI * 2;
    const r = rng() * 0.12;
    const bx = Math.cos(a) * r;
    const bz = Math.sin(a) * r;
    const h = 0.3 + rng() * 0.3;
    const lean = 0.08 + rng() * 0.12;
    const w = 0.025;
    const px = Math.cos(a + Math.PI / 2) * w;
    const pz = Math.sin(a + Math.PI / 2) * w;
    pos.push(bx - px, 0, bz - pz, bx + px, 0, bz + pz, bx + Math.cos(a) * lean, h, bz + Math.sin(a) * lean);
  }
  return paintGradient(triangles(pos), '#4a7a30', '#b2cc62', 0.1, rng);
}

function fern(): THREE.BufferGeometry {
  const rng = createRng(909);
  const parts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * Math.PI * 2 + rng() * 0.4;
    parts.push(frond(new THREE.Vector3(0, 0.03, 0), a, { length: 0.7 + rng() * 0.2, width: 0.12, lift: 0.6, droop: 0.65, segments: 4, color: '#3e7a35' }, rng));
  }
  return merge(parts);
}

function flower(): THREE.BufferGeometry {
  const rng = createRng(1001);
  const parts = [paint(beam(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0.02, 0.36, 0), 0.015, 0.012, 4), '#3f7a33', 0.05, rng)];
  const c = new THREE.Vector3(0.02, 0.38, 0);
  const petals: number[] = [];
  for (let i = 0; i < 5; i++) {
    const a0 = (i / 5) * Math.PI * 2;
    const a1 = a0 + 0.9;
    petals.push(c.x, c.y, c.z, c.x + Math.cos(a0) * 0.13, c.y + 0.05, c.z + Math.sin(a0) * 0.13, c.x + Math.cos(a1) * 0.13, c.y + 0.05, c.z + Math.sin(a1) * 0.13);
  }
  parts.push(paint(triangles(petals), '#e0413c', 0.1, rng));
  parts.push(paint(place(new THREE.ConeGeometry(0.02, 0.08, 4), [c.x, c.y + 0.04, c.z]), '#f2d24b', 0.05, rng));
  return merge(parts);
}

function shell(): THREE.BufferGeometry {
  return paint(place(new THREE.ConeGeometry(0.05, 0.1, 6), [0, 0.03, 0], [Math.PI / 2, 0, 0.3]), '#f1dccb', 0.1);
}

function pebble(): THREE.BufferGeometry {
  return paint(place(new THREE.DodecahedronGeometry(0.08, 0), [0, 0.02, 0], [0.4, 0.2, 0], [1, 0.5, 0.8]), '#9a948a', 0.12);
}

const BUILDERS: Record<string, () => THREE.BufferGeometry> = {
  palm,
  hardwood,
  cabbage_tree: cabbageTree,
  bush,
  stone,
  sticks,
  flint_rock: flintRock,
  shellfish,
  spring,
  fish,
  grass,
  fern,
  flower,
  shell,
  pebble,
};

const cache = new Map<string, THREE.BufferGeometry>();

/** Register or replace a model (e.g. from a loaded glTF) under a key. */
export function registerNatureModel(key: string, build: () => THREE.BufferGeometry): void {
  BUILDERS[key] = build;
  cache.delete(key);
}

export function hasNatureModel(key: string): boolean {
  return key in BUILDERS;
}

export function getNatureModel(key: string): THREE.BufferGeometry {
  let geo = cache.get(key);
  if (!geo) {
    const build = BUILDERS[key];
    if (!build) throw new Error(`Unknown model "${key}"`);
    geo = build();
    geo.computeBoundingSphere();
    cache.set(key, geo);
  }
  return geo;
}
