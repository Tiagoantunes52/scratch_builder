import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { createRng, type Rng } from '../../core/rng';

const tmpColor = new THREE.Color();

/**
 * Bake a colour into a geometry as per-face vertex colours, with a little
 * random variation per face for a hand-made, low-poly look.
 */
export function paint(geo: THREE.BufferGeometry, color: THREE.ColorRepresentation, jitter = 0.06, rng: Rng = createRng(7)): THREE.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo;
  g.deleteAttribute('uv');
  const count = g.getAttribute('position').count;
  const colors = new Float32Array(count * 3);
  const base = new THREE.Color(color);
  for (let i = 0; i < count; i += 3) {
    const k = 1 + (rng() * 2 - 1) * jitter;
    tmpColor.copy(base).multiplyScalar(k);
    for (let v = 0; v < 3 && i + v < count; v++) {
      colors[(i + v) * 3] = tmpColor.r;
      colors[(i + v) * 3 + 1] = tmpColor.g;
      colors[(i + v) * 3 + 2] = tmpColor.b;
    }
  }
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  g.computeVertexNormals();
  return g;
}

/** Vertical gradient (bottom → top colour) instead of a flat colour. */
export function paintGradient(
  geo: THREE.BufferGeometry,
  bottom: THREE.ColorRepresentation,
  top: THREE.ColorRepresentation,
  jitter = 0.05,
  rng: Rng = createRng(11),
): THREE.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo;
  g.deleteAttribute('uv');
  g.computeBoundingBox();
  const { min, max } = g.boundingBox!;
  const pos = g.getAttribute('position');
  const colors = new Float32Array(pos.count * 3);
  const c0 = new THREE.Color(bottom);
  const c1 = new THREE.Color(top);
  for (let i = 0; i < pos.count; i += 3) {
    const k = 1 + (rng() * 2 - 1) * jitter;
    for (let v = 0; v < 3; v++) {
      const t = (pos.getY(i + v) - min.y) / Math.max(1e-6, max.y - min.y);
      tmpColor.copy(c0).lerp(c1, t).multiplyScalar(k);
      colors.set([tmpColor.r, tmpColor.g, tmpColor.b], (i + v) * 3);
    }
  }
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  g.computeVertexNormals();
  return g;
}

/** Colour by a function of position, keeping smooth normals (for organic shapes). */
export function paintSmooth(geo: THREE.BufferGeometry, colorAt: (p: THREE.Vector3, out: THREE.Color) => void): THREE.BufferGeometry {
  geo.computeVertexNormals();
  const g = geo.index ? geo.toNonIndexed() : geo;
  g.deleteAttribute('uv');
  const pos = g.getAttribute('position');
  const colors = new Float32Array(pos.count * 3);
  const p = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    colorAt(p.fromBufferAttribute(pos, i), tmpColor);
    tmpColor.toArray(colors, i * 3);
  }
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return g;
}

/** A bent, knobbly, tapering branch through `points`, closed at both ends. */
export function branch(points: THREE.Vector3[], radius: number, sides: number, rng: Rng): THREE.BufferGeometry {
  const curve = new THREE.CatmullRomCurve3(points);
  const rings = points.length * 4;
  const frames = curve.computeFrenetFrames(rings, false);
  const lobes = [rng() * 6.28, rng() * 6.28];
  const pos: number[] = [];
  const index: number[] = [];
  const v = new THREE.Vector3();
  for (let i = 0; i <= rings; i++) {
    const t = i / rings;
    const centre = curve.getPointAt(t);
    // Rounded, broken-off ends; thinner towards the tip; a few knots on the way.
    const end = Math.min(1, Math.sqrt(Math.min(t, 1 - t) * 14));
    const r = radius * (1 - 0.45 * t) * end * (1 + 0.1 * Math.sin(t * 23 + lobes[0]) + 0.07 * (rng() - 0.5));
    for (let s = 0; s < sides; s++) {
      const a = (s / sides) * Math.PI * 2;
      const k = r * (1 + 0.12 * Math.sin(a * 3 + lobes[1] + t * 5));
      v.copy(centre).addScaledVector(frames.normals[i], Math.cos(a) * k).addScaledVector(frames.binormals[i], Math.sin(a) * k);
      pos.push(v.x, v.y, v.z);
    }
  }
  for (let i = 0; i < rings; i++) {
    for (let s = 0; s < sides; s++) {
      const a = i * sides + s;
      const b = i * sides + ((s + 1) % sides);
      index.push(a, b, a + sides, b, b + sides, a + sides);
    }
  }
  const geo = triangles(pos);
  geo.setIndex(index);
  return geo;
}

/** Merge painted geometries into one (one draw call per model). */
export function merge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const cleaned = parts.map((p) => {
    const g = p.index ? p.toNonIndexed() : p;
    for (const name of Object.keys(g.attributes)) {
      if (name !== 'position' && name !== 'normal' && name !== 'color') g.deleteAttribute(name);
    }
    return g;
  });
  const merged = mergeGeometries(cleaned, false);
  if (!merged) throw new Error('mergeGeometries failed (attribute mismatch)');
  return merged;
}

/** Apply a transform to a geometry in place and return it. */
export function place(
  geo: THREE.BufferGeometry,
  pos: [number, number, number],
  rot: [number, number, number] = [0, 0, 0],
  scale: [number, number, number] = [1, 1, 1],
): THREE.BufferGeometry {
  const m = new THREE.Matrix4().compose(
    new THREE.Vector3(...pos),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(...rot)),
    new THREE.Vector3(...scale),
  );
  geo.applyMatrix4(m);
  return geo;
}

/** Cylinder between two points (for trunks, poles, branches). */
export function beam(a: THREE.Vector3, b: THREE.Vector3, rA: number, rB: number, sides = 6): THREE.BufferGeometry {
  const dir = new THREE.Vector3().subVectors(b, a);
  const len = dir.length();
  const geo = new THREE.CylinderGeometry(rB, rA, len, sides, 1, false);
  geo.translate(0, len / 2, 0);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
  geo.applyQuaternion(q);
  geo.translate(a.x, a.y, a.z);
  return geo;
}

/** Build a triangle list geometry from raw positions. */
export function triangles(positions: number[]): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  return g;
}
