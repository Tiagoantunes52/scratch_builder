import * as THREE from 'three';
import { lerp } from '../../core/math';
import { createRng, type Rng } from '../../core/rng';
import { beam, branch, merge, paint, paintGradient, paintSmooth, place, triangles } from './util';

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
  const parts: THREE.BufferGeometry[] = [];
  const base = new THREE.Color('#5d7f55');
  const tipColor = new THREE.Color('#8fa86c');
  const edge = new THREE.Color('#c2bd7a');
  const dry = new THREE.Color('#5b4526');
  const blades = 30;
  for (let i = 0; i < blades; i++) {
    // Spiral rosette: upright in the middle, arching out at the rim.
    const t = i / (blades - 1);
    const a = i * 2.39996 + rng() * 0.2;
    const elev = 1.4 - t * 1.05 + (rng() - 0.5) * 0.12;
    const len = 0.62 + t * 0.35 + rng() * 0.15;
    const droop = 0.04 + t * 0.2;
    const wide = 0.042 + rng() * 0.012;
    const out = new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
    const side = new THREE.Vector3(-out.z, 0, out.x);
    const rows = 6;
    const pos: number[] = [];
    const index: number[] = [];
    for (let r = 0; r <= rows; r++) {
      const s = r / rows;
      const c = out.clone().multiplyScalar(0.04 + Math.cos(elev) * len * s).add(new THREE.Vector3(0, 0.02 + Math.sin(elev) * len * s - droop * s * s, 0));
      // Widest a third of the way up, folded along the middle, ending in a spine.
      const w = wide * Math.pow(Math.sin(Math.PI * Math.min(1, 0.22 + s * 0.78)), 0.8) * (s < 1 ? 1 : 0);
      for (const k of [-1, 0, 1]) {
        const p = c.clone().addScaledVector(side, k * w).add(new THREE.Vector3(0, k ? w * 0.45 : 0, 0));
        pos.push(p.x, p.y, p.z);
      }
      if (r < rows) {
        for (const k of [0, 1]) {
          const v = r * 3 + k;
          index.push(v, v + 1, v + 3, v + 1, v + 4, v + 3);
        }
      }
    }
    const geo = triangles(pos);
    geo.setIndex(index);
    const shade = 0.85 + rng() * 0.3;
    parts.push(
      paintSmooth(geo, (p, color) => {
        const along = Math.min(1, Math.hypot(p.x, p.z, p.y) / len);
        const rim = Math.min(1, Math.abs(p.dot(side)) / wide);
        color.copy(base).lerp(tipColor, along).lerp(edge, rim * 0.45).multiplyScalar(shade * (0.55 + 0.45 * along));
        if (along > 0.97) color.copy(dry);
      }),
    );
  }
  return merge(parts);
}

function stone(): THREE.BufferGeometry {
  return paint(place(new THREE.DodecahedronGeometry(0.22, 0), [0, 0.07, 0], [0.3, 0.5, 0], [1.1, 0.62, 0.9]), '#8f8b84', 0.08);
}

function sticks(): THREE.BufferGeometry {
  const rng = createRng(404);
  const pale = new THREE.Color('#b3a187');
  const dark = new THREE.Color('#6e5c48');
  const stick = (from: [number, number, number], to: [number, number, number], radius: number) => {
    const a = new THREE.Vector3(...from);
    const b = new THREE.Vector3(...to);
    const points = [0, 0.3, 0.65, 1].map((t) => {
      const p = a.clone().lerp(b, t);
      if (t > 0 && t < 1) p.add(new THREE.Vector3((rng() - 0.5) * 0.14, rng() * 0.03, (rng() - 0.5) * 0.14));
      return p;
    });
    // Sun-bleached on top, darker in the grain and underneath.
    return paintSmooth(branch(points, radius, 8, rng), (p, out) => {
      const grain = 0.5 + 0.5 * Math.sin(p.x * 70 + p.z * 55 + Math.sin(p.x * 13) * 4);
      out.copy(pale).lerp(dark, Math.min(1, grain * 0.4 + Math.max(0, 0.06 - p.y) * 6));
    });
  };
  return merge([stick([-0.6, 0.04, -0.12], [0.62, 0.05, 0.14], 0.05), stick([-0.3, 0.05, 0.32], [0.42, 0.12, -0.28], 0.036), stick([0.12, 0.03, -0.42], [-0.15, 0.09, 0.42], 0.03)]);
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

/** Mussels, limpets and weed for a tide pool; `tidePoolLife` sits on a rock when its scan is loaded. */
function tidePoolLife(): THREE.BufferGeometry {
  const rng = createRng(606);
  const parts: THREE.BufferGeometry[] = [];
  const at = (max: number): [number, number] => {
    const a = rng() * Math.PI * 2;
    const d = Math.sqrt(rng()) * max;
    return [Math.cos(a) * d * 1.2, Math.sin(a) * d];
  };
  const shell = new THREE.Color('#20263a');
  const sheen = new THREE.Color('#56617f');
  for (let i = 0; i < 34; i++) {
    const [x, z] = at(0.17);
    const mussel = place(new THREE.SphereGeometry(0.034, 7, 5), [x, 0.11, z], [rng() * 0.8, rng() * 6.28, 0.5 + rng() * 0.5], [1.15, 0.5, 0.6]);
    parts.push(paintSmooth(mussel, (p, out) => out.copy(shell).lerp(sheen, Math.max(0, p.y - 0.11) * 16)));
  }
  for (let i = 0; i < 6; i++) {
    const [x, z] = at(0.22);
    const ridge = new THREE.Color('#cdbba2');
    parts.push(paintSmooth(place(new THREE.ConeGeometry(0.03, 0.03, 10, 2), [x, 0.12, z]), (p, out) => out.copy(ridge).multiplyScalar(0.75 + 0.25 * Math.sin(Math.atan2(p.z - z, p.x - x) * 9))));
  }
  for (let i = 0; i < 9; i++) {
    const [x, z] = at(0.2);
    parts.push(frond(new THREE.Vector3(x, 0.09, z), rng() * 6.28, { length: 0.16, width: 0.02, lift: 0.05, droop: 0.1, segments: 3, color: '#4f5f2c' }, rng));
  }
  return merge(parts);
}

function shellfish(): THREE.BufferGeometry {
  return merge([paint(place(new THREE.DodecahedronGeometry(0.45, 0), [0, 0.02, 0], [0, 0.4, 0], [1.25, 0.28, 1]), '#5d5a54', 0.08), tidePoolLife()]);
}

/** Split bamboo spout pointing into the pool (towards -x), on two crossed props. */
function springSpout(): THREE.BufferGeometry {
  const rng = createRng(707);
  const green = new THREE.Color('#98a052');
  const node = new THREE.Color('#5f6a2e');
  // Straight canes with a dark, slightly thicker ring at every node.
  const pole = (a: THREE.Vector3, b: THREE.Vector3, r: number) => {
    const along = b.clone().sub(a).normalize();
    const parts = [paintSmooth(beam(a, b, r, r * 0.94, 10), (_p, out) => out.copy(green).multiplyScalar(0.92 + rng() * 0.1))];
    for (let d = 0.12; d < a.distanceTo(b); d += 0.3) {
      const at = a.clone().addScaledVector(along, d);
      parts.push(paintSmooth(beam(at, at.clone().addScaledVector(along, 0.014), r * 1.12, r * 1.12, 10), (_p, out) => out.copy(node)));
    }
    return merge(parts);
  };
  return merge([
    pole(new THREE.Vector3(0.75, 0.6, 0), new THREE.Vector3(-0.6, 0.46, 0), 0.038),
    pole(new THREE.Vector3(-0.22, -0.2, 0.2), new THREE.Vector3(-0.2, 0.62, -0.07), 0.014),
    pole(new THREE.Vector3(-0.22, -0.2, -0.2), new THREE.Vector3(-0.2, 0.62, 0.07), 0.014),
  ]);
}

function spring(): THREE.BufferGeometry {
  const rng = createRng(707);
  return merge([
    paint(place(new THREE.DodecahedronGeometry(0.42, 0), [0.25, 0.2, 0.35], [0.3, 0.2, 0]), '#6f7a5f', 0.1, rng),
    paint(place(new THREE.DodecahedronGeometry(0.34, 0), [0.35, 0.18, -0.4], [0.1, 0.8, 0]), '#717a63', 0.1, rng),
    paint(place(new THREE.DodecahedronGeometry(0.5, 0), [0.7, 0.25, 0]), '#66705a', 0.1, rng),
    springSpout(),
  ]);
}

function fish(): THREE.BufferGeometry {
  const back = new THREE.Color('#2f4a55');
  const flank = new THREE.Color('#a9bcc0');
  const band = new THREE.Color('#d8b04a');
  // Nose at +x. Half height and half width along the body.
  const body = new THREE.SphereGeometry(1, 14, 10).rotateZ(Math.PI / 2);
  const pos = body.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const t = (1 - x) / 2; // 0 nose, 1 tail
    const profile = Math.pow(Math.sin(Math.PI * Math.pow(t, 0.62)), 0.75) + 0.16 * t;
    const r = Math.max(1e-3, Math.hypot(pos.getY(i), pos.getZ(i)));
    const k = (profile / r) * Math.min(1, r * 4);
    pos.setXYZ(i, x * 0.17, pos.getY(i) * k * 0.055, pos.getZ(i) * k * 0.03);
  }
  const painted = paintSmooth(body, (p, out) => {
    out.copy(flank).lerp(back, THREE.MathUtils.smoothstep(p.y, -0.005, 0.03));
    if (Math.abs(p.y - 0.006) < 0.006) out.lerp(band, 0.5);
  });
  const fin = (points: number[]) => paintSmooth(triangles(points), (_p, out) => out.copy(back).lerp(band, 0.35));
  return merge([
    painted,
    fin([-0.15, 0.008, 0, -0.25, 0.065, 0.004, -0.205, 0, 0, -0.15, -0.008, 0, -0.205, 0, 0, -0.25, -0.06, -0.004]),
    fin([0.05, 0.05, 0, -0.02, 0.085, 0, -0.1, 0.035, 0]),
    fin([0.06, -0.005, 0.028, -0.01, -0.02, 0.07, 0.01, 0, 0.028, 0.06, -0.005, -0.028, -0.01, -0.02, -0.07, 0.01, 0, -0.028]),
  ]);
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

/** A few small hibiscus-like blooms on thin stems, with leaves at the base. */
function flower(): THREE.BufferGeometry {
  const rng = createRng(1001);
  const parts: THREE.BufferGeometry[] = [];
  const red = new THREE.Color('#c8342f');
  const throat = new THREE.Color('#5d0f1d');
  for (let f = 0; f < 3; f++) {
    const a = (f / 3) * Math.PI * 2 + rng();
    const foot = new THREE.Vector3(Math.cos(a) * 0.04, 0, Math.sin(a) * 0.04);
    const top = new THREE.Vector3(Math.cos(a) * (0.08 + rng() * 0.07), 0.24 + rng() * 0.16, Math.sin(a) * (0.08 + rng() * 0.07));
    parts.push(paint(beam(foot, top, 0.006, 0.005, 4), '#4d7a3a', 0.05, rng));
    const size = 0.045 + rng() * 0.015;
    const tilt = new THREE.Euler(0.5 + rng() * 0.5, a, 0);
    for (let i = 0; i < 5; i++) {
      // A cupped petal, narrow at the throat and wavy at the rim.
      const petal = new THREE.PlaneGeometry(1, 1, 4, 3);
      const pos = petal.getAttribute('position');
      for (let v = 0; v < pos.count; v++) {
        const along = pos.getY(v) + 0.5;
        const across = pos.getX(v) * 2;
        const width = 0.18 + 0.62 * Math.sin(Math.min(1, along * 1.15) * Math.PI * 0.62);
        pos.setXYZ(v, across * width * size, (0.55 * along - 0.35 * along * along + 0.1 * across * across * along) * size, along * (1 - 0.14 * across * across) * size);
      }
      petal.rotateY((i / 5) * Math.PI * 2);
      const painted = paintSmooth(petal, (p, out) => out.copy(throat).lerp(red, Math.min(1, Math.hypot(p.x, p.z) / size * 2.2)));
      parts.push(painted.applyMatrix4(new THREE.Matrix4().compose(top, new THREE.Quaternion().setFromEuler(tilt), new THREE.Vector3(1, 1, 1))));
    }
  }
  for (let i = 0; i < 6; i++) {
    parts.push(frond(new THREE.Vector3(0, 0.02, 0), (i / 6) * Math.PI * 2 + rng(), { length: 0.15, width: 0.03, lift: 0.14, droop: 0.12, segments: 4, color: '#42702f' }, rng));
  }
  return merge(parts);
}

/** A scallop lying on the sand: a ribbed, domed fan. */
function shell(): THREE.BufferGeometry {
  const pale = new THREE.Color('#f3e6d8');
  const rose = new THREE.Color('#cf8f78');
  const geo = new THREE.PlaneGeometry(1, 1, 22, 5);
  const pos = geo.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    const a = pos.getX(i) * 2.5; // fan angle
    const r = pos.getY(i) + 0.5;
    const rib = Math.cos(pos.getX(i) * Math.PI * 22) * 0.0035 * r;
    const edge = 0.055 * (1 + 0.04 * Math.cos(pos.getX(i) * Math.PI * 22));
    pos.setXYZ(i, Math.sin(a) * r * edge, 0.022 * Math.sin(Math.PI * Math.min(1, 0.1 + r * 0.9)) * Math.cos(a * 0.6) + rib + 0.024, Math.cos(a) * r * edge - 0.02);
  }
  return paintSmooth(geo, (p, out) => {
    const d = Math.hypot(p.x, p.z + 0.02) / 0.055;
    out.copy(rose).lerp(pale, 0.35 + 0.5 * Math.abs(Math.sin(d * 11)) * d + (1 - d) * 0.2);
  });
}

function pebble(): THREE.BufferGeometry {
  const stoneColor = new THREE.Color('#9a9186');
  const geo = place(new THREE.SphereGeometry(0.08, 9, 6), [0, 0.02, 0], [0.4, 0.2, 0], [1, 0.5, 0.78]);
  return paintSmooth(geo, (p, out) => out.copy(stoneColor).multiplyScalar(0.88 + 0.16 * Math.sin(p.x * 60 + p.z * 45)));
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
  tide_pool_life: tidePoolLife,
  spring,
  spring_spout: springSpout,
  fish,
  grass,
  fern,
  flower,
  shell,
  pebble,
};

const cache = new Map<string, THREE.BufferGeometry>();

/** Organic models with their own soft normals; everything else is faceted. */
const SMOOTH = new Set(['sticks', 'bush', 'fish', 'shell', 'tide_pool_life', 'spring_spout', 'flower', 'pebble']);

/** Thin enough for sunlight to shine through. */
const LEAFY = new Set(['flower', 'bush', 'fern']);

export function isLeafyModel(key: string): boolean {
  return LEAFY.has(key);
}

export function isSmoothModel(key: string): boolean {
  return SMOOTH.has(key);
}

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
