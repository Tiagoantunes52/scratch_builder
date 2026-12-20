import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { createRng, type Rng } from '../../core/rng';
import { applyPropShader } from '../materials';

/**
 * Wood, rope and thatch for building pieces. A piece is collected as parts per
 * material and becomes one mesh for each, so a wall costs a few draw calls.
 * UVs are in metres, with v along the grain.
 */
export type TimberKind = 'bark' | 'roughBark' | 'plank' | 'fibre';

const materials = new Map<TimberKind, THREE.MeshStandardMaterial>();
/** Tiling photo materials for a kind, from loaded assets (see assets/bindings.ts). */
const photos = new Map<TimberKind, { source: THREE.MeshStandardMaterial; metres: number }>();

export function registerTimberPhoto(kind: TimberKind, source: THREE.MeshStandardMaterial, metres: number): void {
  photos.set(kind, { source, metres });
  materials.delete(kind);
}

/** Wood grain (or straw) drawn in code: long streaks along v. Brightness only; parts bring the colour. */
function grainTexture(seed: number, streaks: number, contrast: number): THREE.DataTexture {
  const w = 128;
  const h = 256;
  const rng = createRng(seed);
  // Every streak is a smooth, tiling wave along v with its own phase.
  const columns = Array.from({ length: streaks }, () => ({ level: rng(), a: rng() * 6.28, b: rng() * 6.28, k: 1 + Math.floor(rng() * 3) }));
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const t = (y / h) * Math.PI * 2;
    for (let x = 0; x < w; x++) {
      const drift = Math.sin(t) * 0.35 + Math.sin(t * 2 + 1.3) * 0.2;
      const u = ((x / w) * streaks + drift + streaks) % streaks;
      const i = Math.floor(u);
      const f = u - i;
      const value = (c: (typeof columns)[number]) => c.level + 0.25 * Math.sin(t * c.k + c.a) + 0.12 * Math.sin(t * 7 + c.b);
      const s = f * f * (3 - 2 * f);
      const v = value(columns[i]) * (1 - s) + value(columns[(i + 1) % streaks]) * s;
      const fine = (rng() - 0.5) * 0.12;
      const g = Math.round(255 * Math.max(0, Math.min(1, 1 - contrast * (1 - v) + fine * contrast)));
      data.set([g, g, g, 255], (y * w + x) * 4);
    }
  }
  const tex = new THREE.DataTexture(data, w, h, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

export function timberMaterial(kind: TimberKind): THREE.MeshStandardMaterial {
  let mat = materials.get(kind);
  if (mat) return mat;
  const photo = photos.get(kind);
  if (photo) {
    mat = photo.source.clone();
    const tile = (t: THREE.Texture | null) => {
      if (!t) return null;
      const copy = t.clone();
      copy.wrapS = copy.wrapT = THREE.RepeatWrapping;
      copy.repeat.setScalar(1 / photo.metres);
      return copy;
    };
    mat.map = tile(mat.map);
    mat.normalMap = tile(mat.normalMap);
    mat.roughnessMap = tile(mat.roughnessMap);
    mat.metalnessMap = null;
    mat.aoMap = null;
    mat.metalness = 0;
  } else {
    const grain = grainTexture(kind === 'fibre' ? 5 : 3, kind === 'fibre' ? 40 : 22, kind === 'fibre' ? 0.6 : 0.45);
    grain.repeat.set(kind === 'fibre' ? 5 : 4, 0.8);
    mat = new THREE.MeshStandardMaterial({ map: grain, bumpMap: grain, bumpScale: kind === 'fibre' ? 1.5 : 0.8, roughness: 0.9, metalness: 0 });
  }
  mat.vertexColors = true;
  mat.side = THREE.DoubleSide;
  applyPropShader(mat, 0);
  materials.set(kind, mat);
  return mat;
}

const tmp = new THREE.Color();

/** Collects parts by material. */
export class Timber {
  private parts = new Map<TimberKind, THREE.BufferGeometry[]>();

  constructor(private readonly rng: Rng) {}

  /** Adds a geometry (with normals and metre UVs) in one colour, slightly varied. */
  add(kind: TimberKind, geo: THREE.BufferGeometry, color: THREE.ColorRepresentation, vary = 0.1): void {
    const g = geo.index ? geo.toNonIndexed() : geo;
    const count = g.getAttribute('position').count;
    tmp.set(color).multiplyScalar(1 + (this.rng() - 0.5) * 2 * vary);
    const colors = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) tmp.toArray(colors, i * 3);
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    let list = this.parts.get(kind);
    if (!list) this.parts.set(kind, (list = []));
    list.push(g);
  }

  /** A round log, a little crooked, with pale cut ends. */
  log(kind: 'bark' | 'roughBark', a: THREE.Vector3, b: THREE.Vector3, rA: number, rB: number, color: THREE.ColorRepresentation = '#ffffff'): void {
    const length = a.distanceTo(b);
    const rings = Math.max(2, Math.round(length / 0.35));
    const sides = 10;
    const body = new THREE.CylinderGeometry(rB, rA, length, sides, rings, true);
    const pos = body.getAttribute('position');
    const uv = body.getAttribute('uv');
    const phase = this.rng() * 6.28;
    const offset = this.rng() * 5;
    const wobble = (y: number): [number, number] => {
      const t = (y / length + 0.5) * Math.PI;
      return [Math.sin(t * 1.7 + phase) * rA * 0.12 * Math.sin(t), Math.cos(t * 2.1 + phase) * rA * 0.12 * Math.sin(t)];
    };
    for (let i = 0; i < pos.count; i++) {
      const [dx, dz] = wobble(pos.getY(i));
      const bulge = 1 + 0.05 * Math.sin(pos.getY(i) * 9 + uv.getX(i) * 12.57 + phase);
      pos.setXYZ(i, pos.getX(i) * bulge + dx, pos.getY(i), pos.getZ(i) * bulge + dz);
      uv.setXY(i, uv.getX(i) * Math.PI * 2 * rA + offset, pos.getY(i) + offset);
    }
    body.computeVertexNormals();
    const turn = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
    const m = new THREE.Matrix4().compose(a.clone().lerp(b, 0.5), turn, new THREE.Vector3(1, 1, 1));
    this.add(kind, body.applyMatrix4(m), color, 0.14);
    for (const end of [-1, 1]) {
      const cut = new THREE.CircleGeometry((end < 0 ? rA : rB) * 0.97, sides);
      cut.rotateX(end < 0 ? Math.PI / 2 : -Math.PI / 2).translate(0, (end * length) / 2, 0);
      this.add('plank', cut.applyMatrix4(m), '#c9a877', 0.08);
    }
  }

  /** A sawn board centred at `at`, its grain along x; never quite straight. */
  plank(length: number, thickness: number, width: number, at: [number, number, number], tilt = 0): void {
    const box = new THREE.BoxGeometry(length, thickness, width);
    const pos = box.getAttribute('position');
    const normal = box.getAttribute('normal');
    const uv = box.getAttribute('uv');
    const offset = this.rng() * 7;
    for (let i = 0; i < pos.count; i++) {
      const across = Math.abs(normal.getY(i)) > 0.5 ? pos.getZ(i) : pos.getY(i);
      // The cut ends show short grain; everything else runs lengthwise.
      if (Math.abs(normal.getX(i)) > 0.5) uv.setXY(i, pos.getZ(i) + offset, pos.getY(i) * 0.3);
      else uv.setXY(i, across + offset, pos.getX(i) + offset);
    }
    box.applyMatrix4(
      new THREE.Matrix4().compose(
        new THREE.Vector3(...at),
        new THREE.Quaternion().setFromEuler(new THREE.Euler((this.rng() - 0.5) * 0.02 + tilt, (this.rng() - 0.5) * 0.012, (this.rng() - 0.5) * 0.01)),
        new THREE.Vector3(1, 1, 1),
      ),
    );
    this.add('plank', box, this.rng() < 0.5 ? '#b58c60' : '#a07a52', 0.14);
  }

  /** A few turns of cord around a pole that runs along `axis`. */
  lashing(at: THREE.Vector3, axis: THREE.Vector3, radius: number, turns = 4): void {
    const turn = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), axis.clone().normalize());
    for (let i = 0; i < turns; i++) {
      const ring = new THREE.TorusGeometry(radius, 0.011, 4, 12);
      ring.rotateX((this.rng() - 0.5) * 0.2);
      ring.translate(0, 0, (i - (turns - 1) / 2) * 0.021);
      ring.applyQuaternion(turn).translate(at.x, at.y, at.z);
      this.add('fibre', ring, '#b59a68', 0.15);
    }
  }

  /** One mesh per material, all casting and receiving shadows. */
  build(): THREE.Group {
    const group = new THREE.Group();
    for (const [kind, parts] of this.parts) {
      const geo = mergeGeometries(parts, false);
      if (!geo) throw new Error(`Could not merge ${kind} parts`);
      const mesh = new THREE.Mesh(geo, timberMaterial(kind));
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      group.add(mesh);
    }
    return group;
  }
}

/** Side of the patches that storms tear out of thatch, in metres. */
const PATCH = 0.34;

/** Whether the patch at a spot on a slope is gone: across, and down from the ridge. `loss` is the share missing. */
function isTorn(across: number, down: number, loss: number): boolean {
  const i = Math.floor(across / PATCH) + 64;
  const j = Math.floor(down / PATCH);
  return createRng(i * 7919 + j * 104729 + 5)() < loss;
}

/**
 * One slope of shaggy thatch: overlapping rows of hanging leaf strips on the
 * triangle or trapezoid between an eave and a ridge of the given half widths,
 * on a dark backing that keeps the sky from showing through. `loss` (0..1) tears
 * patches out of both.
 */
export function thatchSlope(timber: Timber, rng: Rng, opts: { eaveHalf: number; ridgeHalf: number; run: number; rise: number; rows: number; place: THREE.Matrix4; colors?: [main: string, other: string]; loss?: number }): void {
  const { eaveHalf, ridgeHalf, run, rise, rows, place, colors = ['#cdb072', '#a3894f'], loss = 0 } = opts;
  const slopeLength = Math.hypot(run, rise);
  const cells = Math.ceil(slopeLength / PATCH);
  const point = (x: number, d: number) => new THREE.Vector3(x, rise * (1 - d / slopeLength), (run * d) / slopeLength);
  for (let j = 0; j < cells; j++) {
    const [d0, d1] = [(j / cells) * slopeLength, ((j + 1) / cells) * slopeLength];
    const halfAt = (d: number) => ridgeHalf + (eaveHalf - ridgeHalf) * (d / slopeLength) - 0.04;
    const edge = halfAt(d1);
    for (let x = -Math.ceil(edge / PATCH) * PATCH; x < edge; x += PATCH) {
      if (isTorn(x + PATCH / 2, (d0 + d1) / 2, loss)) continue;
      const clip = (v: number, d: number) => Math.max(-halfAt(d), Math.min(halfAt(d), v));
      const corners = [point(clip(x, d0), d0), point(clip(x, d1), d1), point(clip(x + PATCH, d0), d0), point(clip(x + PATCH, d1), d1)];
      const quad = new THREE.BufferGeometry().setFromPoints([0, 1, 2, 1, 3, 2].map((k) => corners[k]));
      quad.setAttribute('uv', new THREE.Float32BufferAttribute([0, 1, 2, 1, 3, 2].flatMap((k) => [corners[k].x, corners[k].z]), 2));
      quad.computeVertexNormals();
      timber.add('fibre', quad.applyMatrix4(place), '#75643a', 0.04);
    }
  }
  const down = new THREE.Vector3(0, -rise, run).normalize();
  const out = new THREE.Vector3(0, run, rise).normalize();
  const slope = Math.hypot(run, rise);
  for (let r = 0; r < rows; r++) {
    // From the eave up, so every row covers the top of the one below.
    const t = r / rows;
    const half = eaveHalf + (ridgeHalf - eaveHalf) * t;
    const strips = Math.max(3, Math.round((half * 2) / 0.085));
    const strip = (slope / rows) * 2.1;
    for (let s = 0; s < strips; s++) {
      const x = -half + ((s + 0.5 + (rng() - 0.5) * 0.7) / strips) * half * 2;
      const len = strip * (0.85 + rng() * 0.35);
      const w = 0.05 + rng() * 0.03;
      const lean = (rng() - 0.5) * 0.16 + (x / Math.max(half, 0.01)) * 0.06;
      const top = new THREE.Vector3(x, rise * Math.min(1, t + 1 / rows), run * (1 - Math.min(1, t + 1 / rows))).addScaledVector(out, 0.03 + rng() * 0.015);
      const lift = 0.02 + rng() * 0.035;
      const bottom = top.clone().addScaledVector(down, len).addScaledVector(out, lift - 0.02).add(new THREE.Vector3(lean * len, 0, 0));
      const geo = new THREE.BufferGeometry();
      geo.setAttribute(
        'position',
        new THREE.Float32BufferAttribute([top.x - w, top.y, top.z, bottom.x - w * 0.5, bottom.y, bottom.z, top.x + w, top.y, top.z, bottom.x - w * 0.5, bottom.y, bottom.z, bottom.x + w * 0.5, bottom.y - 0.02, bottom.z, top.x + w, top.y, top.z], 3),
      );
      const u = rng() * 3;
      const color = rng() < 0.2 ? colors[1] : colors[0];
      // A strip hangs over the patch it's tied to and the one below.
      const fromRidge = slopeLength * (1 - Math.min(1, t + 1 / rows));
      if (loss && (isTorn(x, fromRidge, loss) || isTorn(x, fromRidge + len * 0.7, loss))) continue;
      geo.setAttribute('uv', new THREE.Float32BufferAttribute([u, len, u + 0.02, 0, u + 0.1, len, u + 0.02, 0, u + 0.08, 0, u + 0.1, len], 2));
      geo.computeVertexNormals();
      timber.add('fibre', geo.applyMatrix4(place), color, 0.2);
    }
  }
}
