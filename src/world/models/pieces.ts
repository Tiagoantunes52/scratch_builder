import * as THREE from 'three';
import { createRng } from '../../core/rng';
import { receiveGroundLight } from '../groundLight';
import { propMaterial } from '../materials';
import type { Shape } from '../Physics';
import { createFlame } from './flame';
import { getModel, hasModel } from './registry';
import { Timber, thatchSlope } from './timber';
import { beam, merge, paint, place } from './util';

/** Placement data a piece is built from (also what gets saved). */
export interface PieceTransform {
  x: number;
  y: number;
  z: number;
  /** Radians around Y. */
  rot: number;
  params: PieceParams;
}

export interface PieceParams {
  /** Platform: ground height under each stilt (world Y), in order -x-z, +x-z, -x+z, +x+z. */
  legs?: number[];
  /** Steps: vertical drop from deck to ground. */
  drop?: number;
}

export interface PieceBuild {
  object: THREE.Object3D;
  /** World-space colliders. */
  colliders: Shape[];
  /** Flickering flame, animated by the building module. */
  fire?: THREE.Object3D;
  /** Water in a basin; `bottom` and `top` are its height when empty and full. */
  water?: { surface: THREE.Object3D; bottom: number; top: number };
}

export interface PieceConfig {
  cellSize: number;
  wallHeight: number;
}

type PieceBuilder = (t: PieceTransform, cfg: PieceConfig) => PieceBuild;

const WOOD = '#a1855f';
const WOOD_DARK = '#6b4a32';

function meshOf(geo: THREE.BufferGeometry, t: PieceTransform): THREE.Mesh {
  const mesh = new THREE.Mesh(geo, propMaterial(0));
  mesh.position.set(t.x, t.y, t.z);
  mesh.rotation.y = t.rot;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

/** Axis-aligned box from a local-space box (rotations are multiples of 90°). */
function aabb(t: PieceTransform, minX: number, maxX: number, minY: number, maxY: number, minZ: number, maxZ: number): Shape {
  const c = Math.round(Math.cos(t.rot));
  const s = Math.round(Math.sin(t.rot));
  const corners = [
    [minX, minZ],
    [maxX, minZ],
    [minX, maxZ],
    [maxX, maxZ],
  ].map(([x, z]) => [t.x + x * c + z * s, t.z - x * s + z * c]);
  const xs = corners.map((p) => p[0]);
  const zs = corners.map((p) => p[1]);
  return { kind: 'box', minX: Math.min(...xs), maxX: Math.max(...xs), minY: t.y + minY, maxY: t.y + maxY, minZ: Math.min(...zs), maxZ: Math.max(...zs) };
}

/** Local XZ → world XZ for any rotation. */
function toWorld(t: PieceTransform, x: number, z: number) {
  const c = Math.cos(t.rot);
  const s = Math.sin(t.rot);
  return { x: t.x + x * c + z * s, z: t.z - x * s + z * c };
}

function standing(group: THREE.Group, t: PieceTransform): THREE.Group {
  group.position.set(t.x, t.y, t.z);
  group.rotation.y = t.rot;
  return group;
}

const v3 = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const UP = v3(0, 1, 0);

const platform: PieceBuilder = (t, cfg) => {
  const rng = createRng(31);
  const wood = new Timber(rng);
  const h = cfg.cellSize / 2;
  const planks = 9;
  const w = cfg.cellSize / planks;
  for (let j = 0; j < planks; j++) {
    // Full length, so neighbouring platforms still meet; only width and height vary.
    wood.plank(cfg.cellSize, 0.06, w - 0.012 - rng() * 0.012, [0, -0.034 - rng() * 0.006, -h + w * (j + 0.5)]);
  }
  for (const x of [-h + 0.15, h - 0.15]) wood.log('bark', v3(x, -0.15, -h), v3(x, -0.15, h), 0.08, 0.075);
  const legs = t.params.legs ?? [t.y - 1.5, t.y - 1.5, t.y - 1.5, t.y - 1.5];
  const posts: Array<[number, number]> = [
    [-h + 0.15, -h + 0.15],
    [h - 0.15, -h + 0.15],
    [-h + 0.15, h - 0.15],
    [h - 0.15, h - 0.15],
  ];
  const colliders: Shape[] = [aabb(t, -h, h, -0.25, 0, -h, h)];
  posts.forEach(([px, pz], i) => {
    const bottom = legs[i] - t.y - 0.3;
    wood.log('roughBark', v3(px, bottom, pz), v3(px, -0.08, pz), 0.115, 0.1);
    wood.lashing(v3(px, -0.26, pz), UP, 0.112, 5);
    const w2 = toWorld(t, px, pz);
    colliders.push({ kind: 'circle', x: w2.x, z: w2.z, r: 0.12, yMin: legs[i] - 0.5, yMax: t.y - 0.25 });
  });
  // Diagonal braces under the deck.
  wood.log('bark', v3(-h + 0.15, Math.max(legs[0], legs[1]) - t.y + 0.2, -h + 0.15), v3(h - 0.15, -0.25, -h + 0.15), 0.045, 0.04);
  wood.log('bark', v3(h - 0.15, Math.max(legs[2], legs[3]) - t.y + 0.2, h - 0.15), v3(-h + 0.15, -0.25, h - 0.15), 0.045, 0.04);
  return { object: standing(wood.build(), t), colliders };
};

function logWall(t: PieceTransform, cfg: PieceConfig, door: boolean): PieceBuild {
  const rng = createRng(door ? 41 : 43);
  const h = cfg.cellSize / 2;
  const H = cfg.wallHeight;
  const wood = new Timber(rng);
  const logs = 9;
  const doorHalf = 0.5;
  const doorTop = 2.05;
  // Rails on the inside, tied to every log.
  const rails = door ? [H - 0.3] : [0.55, H - 0.35];
  for (let j = 0; j < logs; j++) {
    const x = -h + 0.11 + (j * (cfg.cellSize - 0.22)) / (logs - 1);
    const inDoor = door && Math.abs(x) < doorHalf;
    const y0 = inDoor ? doorTop + 0.06 : 0;
    wood.log('bark', v3(x, y0, 0), v3(x + (rng() - 0.5) * 0.02, H + 0.1 * rng(), 0), 0.118, 0.104);
    for (const y of rails) if (y > y0) wood.lashing(v3(x, y, 0.05), UP, 0.135, 3);
  }
  for (const y of rails) wood.log('bark', v3(-h, y, 0.13), v3(h, y, 0.13), 0.042, 0.036);
  if (door) wood.log('roughBark', v3(-doorHalf - 0.12, doorTop, 0), v3(doorHalf + 0.12, doorTop, 0), 0.085, 0.08);
  const colliders: Shape[] = door
    ? [aabb(t, -h, -doorHalf, 0, H, -0.14, 0.14), aabb(t, doorHalf, h, 0, H, -0.14, 0.14), aabb(t, -doorHalf, doorHalf, doorTop, H, -0.14, 0.14)]
    : [aabb(t, -h, h, 0, H, -0.14, 0.14)];
  return { object: standing(wood.build(), t), colliders };
}

const roof: PieceBuilder = (t, cfg) => {
  const rng = createRng(51);
  const wood = new Timber(rng);
  const half = cfg.cellSize / 2 + 0.35;
  const rise = 1.1;
  // Dark underside, so no light shows between the strips.
  const lining = new THREE.ConeGeometry((half - 0.04) * Math.SQRT2, rise - 0.04, 4, 1, true).rotateY(Math.PI / 4).translate(0, rise / 2 - 0.02, 0);
  wood.add('fibre', lining, '#7d6538');
  for (let side = 0; side < 4; side++) {
    thatchSlope(wood, rng, { eaveHalf: half, ridgeHalf: 0.06, run: half, rise, rows: 9, place: new THREE.Matrix4().makeRotationY((side * Math.PI) / 2) });
    // Hip rafters, seen from below.
    const a = (side * Math.PI) / 2 + Math.PI / 4;
    wood.log('bark', v3(Math.cos(a) * half * 1.36, 0.0, Math.sin(a) * half * 1.36), v3(0, rise - 0.08, 0), 0.04, 0.032);
  }
  wood.lashing(v3(0, rise + 0.06, 0), UP, 0.07, 6);
  return { object: standing(wood.build(), t), colliders: [] };
};

const steps: PieceBuilder = (t, cfg) => {
  const rng = createRng(61);
  const h = cfg.cellSize / 2;
  const drop = Math.max(0.2, t.params.drop ?? 1.2);
  const wood = new Timber(rng);
  for (const x of [-0.72, 0.72]) wood.log('roughBark', v3(x, -0.14, -h), v3(x, -drop - 0.14, h), 0.085, 0.085);
  const n = Math.max(2, Math.round(drop / 0.26));
  for (let j = 0; j < n; j++) {
    const f = (j + 0.5) / n;
    const at = v3(0, -drop * f, -h + cfg.cellSize * f);
    wood.plank(1.6 + rng() * 0.06, 0.06, cfg.cellSize / n + 0.03, [at.x, at.y, at.z]);
  }
  // Rises towards local -z (the platform edge).
  const c = Math.round(Math.cos(t.rot));
  const s = Math.round(Math.sin(t.rot));
  const box = aabb(t, -0.8, 0.8, 0, 0, -h, h) as Extract<Shape, { kind: 'box' }>;
  // Local -z in world: (-s, -c).
  const axis: 'x' | 'z' = s !== 0 ? 'x' : 'z';
  const dir = (axis === 'x' ? -s : -c) as 1 | -1;
  return {
    object: standing(wood.build(), t),
    colliders: [{ kind: 'ramp', minX: box.minX, maxX: box.maxX, minZ: box.minZ, maxZ: box.maxZ, yLow: t.y - drop, yHigh: t.y, axis, dir }],
  };
};

const campfire: PieceBuilder = (t) => {
  const rng = createRng(71);
  const wood = new Timber(rng);
  // Charred logs leaning together, and a few lying in the ash.
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + rng() * 0.3;
    wood.log('bark', v3(Math.cos(a) * 0.4, 0.03, Math.sin(a) * 0.4), v3(-Math.cos(a) * 0.05, 0.4 + rng() * 0.12, -Math.sin(a) * 0.05), 0.045, 0.034, i % 3 ? '#4a4039' : '#2b2523');
  }
  for (const a of [0.5, 2.4]) wood.log('bark', v3(Math.cos(a) * -0.3, 0.05, Math.sin(a) * -0.3), v3(Math.cos(a) * 0.3, 0.06, Math.sin(a) * 0.3), 0.05, 0.045, '#231e1c');
  const ash = new THREE.CircleGeometry(0.46, 20).rotateX(-Math.PI / 2).translate(0, 0.035, 0);
  wood.add('plank', ash, '#4a4643');
  const group = wood.build();

  // A ring of real stones when their scan is loaded.
  const stone = getModel('stone').lods[0].parts;
  const count = 11;
  const m = new THREE.Matrix4();
  for (const part of stone) {
    part.geometry.userData.shared = true;
    const ring = new THREE.InstancedMesh(part.geometry, part.material, count);
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2 + (rng() - 0.5) * 0.15;
      const s = 0.8 + rng() * 0.35;
      m.compose(v3(Math.cos(a) * 0.53, 0.01, Math.sin(a) * 0.53), new THREE.Quaternion().setFromEuler(new THREE.Euler(rng() * 0.4, rng() * 6.28, rng() * 0.4)), v3(s, s * 1.2, s));
      ring.setMatrixAt(i, m);
    }
    ring.castShadow = ring.receiveShadow = true;
    group.add(ring);
  }

  const fire = new THREE.Group();
  fire.add(createFlame(0.95, 1.15));
  fire.position.y = 0.06;
  group.add(fire);
  return { object: standing(group, t), colliders: [{ kind: 'circle', x: t.x, z: t.z, r: 0.55, yMin: t.y - 0.2, yMax: t.y + 0.45 }], fire };
};

/** A funnel of palm leaves on three poles, dripping into a hollowed log. */
const rainCatcher: PieceBuilder = (t) => {
  const rng = createRng(91);
  const wood = new Timber(rng);
  const rim = 0.62;
  const rimY = 1.22;
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2 + 0.5;
    const top = v3(Math.cos(a) * rim * 0.98, rimY + 0.12, Math.sin(a) * rim * 0.98);
    wood.log('bark', v3(Math.cos(a) * 0.74, -0.15, Math.sin(a) * 0.74), top, 0.036, 0.028);
    const b = a + (Math.PI * 2) / 3;
    wood.log('bark', v3(Math.cos(a) * rim, rimY, Math.sin(a) * rim), v3(Math.cos(b) * rim, rimY, Math.sin(b) * rim), 0.024, 0.02);
    wood.lashing(v3(Math.cos(a) * rim, rimY, Math.sin(a) * rim), UP, 0.044, 4);
  }
  // Overlapping leaves, hung over the rim and sagging to the hole in the middle.
  const leaves = 13;
  for (let i = 0; i < leaves; i++) {
    const a = (i / leaves) * Math.PI * 2;
    const out = v3(Math.cos(a), 0, Math.sin(a));
    const side = v3(-out.z, 0, out.x);
    const pos: number[] = [];
    const uv: number[] = [];
    const index: number[] = [];
    const rows = 5;
    const tip = rim + 0.1 + rng() * 0.08;
    for (let r = 0; r <= rows; r++) {
      const s = r / rows;
      const d = 0.05 + s * (tip - 0.05);
      const y = 0.74 + 0.5 * Math.pow(Math.min(1, d / rim), 1.25) - Math.max(0, d - rim) * 0.9 + (i % 2) * 0.012;
      const w = 0.035 + 0.17 * Math.sin(Math.PI * Math.min(0.92, 0.12 + s * 0.8));
      for (const k of [-1, 0, 1]) {
        pos.push(out.x * d + side.x * w * k, y + Math.abs(k) * 0.02, out.z * d + side.z * w * k);
        uv.push(i * 0.37 + k * w, d);
      }
      if (r < rows) for (const k of [0, 1]) index.push(r * 3 + k, r * 3 + k + 3, r * 3 + k + 1, r * 3 + k + 1, r * 3 + k + 3, r * 3 + k + 4);
    }
    const leaf = new THREE.BufferGeometry();
    leaf.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    leaf.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    leaf.setIndex(index);
    leaf.computeVertexNormals();
    wood.add('fibre', leaf, i % 3 ? '#7d9448' : '#95a052', 0.12);
  }
  // The basin: bark outside, pale wood inside and on the rim.
  const r = 0.27;
  const h = 0.42;
  const uvMetres = (geo: THREE.BufferGeometry, across: number, along: number) => {
    const attr = geo.getAttribute('uv');
    for (let i = 0; i < attr.count; i++) attr.setXY(i, attr.getX(i) * across, attr.getY(i) * along);
    return geo;
  };
  wood.add('roughBark', uvMetres(new THREE.CylinderGeometry(r, r * 1.04, h, 18, 1, true), Math.PI * 2 * r, h).translate(0, h / 2 - 0.03, 0), '#ffffff');
  wood.add('plank', uvMetres(new THREE.CylinderGeometry(r * 0.8, r * 0.74, h - 0.08, 18, 1, true), 1.2, h).translate(0, h / 2 + 0.01, 0), '#8f6d47');
  wood.add('plank', new THREE.RingGeometry(r * 0.8, r, 18).rotateX(-Math.PI / 2).translate(0, h - 0.03, 0), '#c9a877');
  wood.add('plank', new THREE.CircleGeometry(r * 0.76, 18).rotateX(-Math.PI / 2).translate(0, 0.05, 0), '#6d5236');
  const group = wood.build();

  const surface = new THREE.Mesh(new THREE.CircleGeometry(r * 0.79, 20).rotateX(-Math.PI / 2), basinWater);
  surface.userData.effect = true;
  group.add(surface);
  return {
    object: standing(group, t),
    colliders: [{ kind: 'circle', x: t.x, z: t.z, r: 0.6, yMin: t.y - 0.2, yMax: t.y + 1.2 }],
    water: { surface, bottom: 0.07, top: h - 0.07 },
  };
};

const basinWater = receiveGroundLight(new THREE.MeshStandardMaterial({ color: '#4f8a8c', roughness: 0.06, metalness: 0, transparent: true, opacity: 0.86 }));

/** Model key a loaded asset can bind to, to replace the lean-to's placeholder (see assets/bindings.ts). */
export const LEAN_TO_ASSET = 'lean_to_asset';

/**
 * Lean-to: a ridge pole on two front posts, sloping down to the ground at the
 * back (open at +Z). Uses the bound asset when it loaded, else a placeholder
 * of the same size and shape.
 */
const leanTo: PieceBuilder = (t) => (hasModel(LEAN_TO_ASSET) ? leanToFromAsset(t) : leanToPlaceholder(t));

function leanToFromAsset(t: PieceTransform): PieceBuild {
  const model = getModel(LEAN_TO_ASSET);
  const lod = new THREE.LOD();
  model.lods.forEach((level, i) => {
    const group = new THREE.Group();
    for (const part of level.parts) {
      // Shared with every other lean-to: never disposed with the piece.
      part.geometry.userData.shared = true;
      const mesh = new THREE.Mesh(part.geometry, part.material);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      group.add(mesh);
    }
    lod.addLevel(group, i === 0 ? 0 : model.lods[i - 1].maxDistance);
  });
  lod.position.set(t.x, t.y, t.z);
  lod.rotation.y = t.rot;
  // Front posts, and the low back of the slope (you can stand under the front half).
  const colliders: Shape[] = [];
  for (const [lx, lz, r, h] of [
    [-1.6, 1.1, 0.1, 1.9],
    [1.6, 1.1, 0.1, 1.9],
    [-0.8, -1.0, 0.5, 0.75],
    [0.8, -1.0, 0.5, 0.75],
  ] as const) {
    const w = toWorld(t, lx, lz);
    colliders.push({ kind: 'circle', x: w.x, z: w.z, r, yMin: t.y - 0.2, yMax: t.y + h });
  }
  return { object: lod, colliders };
}

function leanToPlaceholder(t: PieceTransform): PieceBuild {
  const rng = createRng(81);
  const parts: THREE.BufferGeometry[] = [];
  const ridgeY = 1.7;
  const ridgeZ = 0.8;
  const backZ = -1.25;
  for (const x of [-1.05, 1.05]) {
    parts.push(paint(beam(new THREE.Vector3(x, -0.1, ridgeZ), new THREE.Vector3(x, ridgeY + 0.15, ridgeZ), 0.06, 0.05, 5), WOOD_DARK, 0.06, rng));
  }
  parts.push(paint(beam(new THREE.Vector3(-1.3, ridgeY, ridgeZ), new THREE.Vector3(1.3, ridgeY, ridgeZ), 0.055, 0.05, 5), WOOD, 0.06, rng));
  for (const x of [-1.0, 0, 1.0]) {
    parts.push(paint(beam(new THREE.Vector3(x, ridgeY + 0.05, ridgeZ + 0.15), new THREE.Vector3(x, 0, backZ), 0.04, 0.04, 4), WOOD, 0.06, rng));
  }
  // Thatch: overlapping rows of fronds down the slope.
  const rows = 5;
  const slopeLen = Math.hypot(ridgeY, ridgeZ - backZ);
  const angle = Math.atan2(ridgeY, ridgeZ - backZ);
  for (let r = 0; r < rows; r++) {
    const f = (r + 0.5) / rows;
    const y = ridgeY * (1 - f) + 0.08;
    const z = ridgeZ - (ridgeZ - backZ) * f;
    const row = place(new THREE.BoxGeometry(2.6, 0.06, slopeLen / rows + 0.18), [0, y, z], [angle, 0, 0]);
    parts.push(paint(row, r % 2 ? '#7f9a46' : '#8ea64f', 0.12, rng));
  }
  parts.push(paint(place(new THREE.BoxGeometry(1.5, 0.07, 1.3), [0, 0.03, -0.15]), '#9a9a52', 0.1, rng));
  const colliders: Shape[] = [];
  for (const [lx, lz, r] of [
    [-1.05, ridgeZ, 0.1],
    [1.05, ridgeZ, 0.1],
    [-0.6, -0.95, 0.45],
    [0.6, -0.95, 0.45],
  ] as const) {
    const w = toWorld(t, lx, lz);
    colliders.push({ kind: 'circle', x: w.x, z: w.z, r, yMin: t.y - 0.2, yMax: t.y + (r > 0.2 ? 0.7 : ridgeY) });
  }
  return { object: meshOf(merge(parts), t), colliders };
}

const BUILDERS: Record<string, PieceBuilder> = {
  platform,
  wall: (t, cfg) => logWall(t, cfg, false),
  doorway: (t, cfg) => logWall(t, cfg, true),
  roof,
  steps,
  campfire,
  rain_catcher: rainCatcher,
  lean_to: leanTo,
};

export function registerPieceModel(key: string, builder: PieceBuilder): void {
  BUILDERS[key] = builder;
}

export function buildPiece(model: string, t: PieceTransform, cfg: PieceConfig): PieceBuild {
  const b = BUILDERS[model];
  if (!b) throw new Error(`Unknown piece model "${model}"`);
  return b(t, cfg);
}
