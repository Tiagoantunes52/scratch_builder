import * as THREE from 'three';
import { createRng } from '../../core/rng';
import { propMaterial } from '../materials';
import type { Shape } from '../Physics';
import { getModel, hasModel } from './registry';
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
}

export interface PieceConfig {
  cellSize: number;
  wallHeight: number;
}

type PieceBuilder = (t: PieceTransform, cfg: PieceConfig) => PieceBuild;

const WOOD = '#a1855f';
const WOOD_DARK = '#6b4a32';
const PLANK_A = '#a7784c';
const PLANK_B = '#956a42';
const LASHING = '#6d5a3a';
const THATCH = '#c9a85c';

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

const platform: PieceBuilder = (t, cfg) => {
  const rng = createRng(31);
  const h = cfg.cellSize / 2;
  const parts: THREE.BufferGeometry[] = [];
  const planks = 7;
  const w = cfg.cellSize / planks;
  for (let j = 0; j < planks; j++) {
    parts.push(paint(place(new THREE.BoxGeometry(cfg.cellSize, 0.08, w - 0.02), [0, -0.04, -h + w * (j + 0.5)]), j % 2 ? PLANK_A : PLANK_B, 0.06, rng));
  }
  parts.push(paint(place(new THREE.BoxGeometry(0.14, 0.16, cfg.cellSize), [-h + 0.15, -0.16, 0]), WOOD_DARK, 0.05, rng));
  parts.push(paint(place(new THREE.BoxGeometry(0.14, 0.16, cfg.cellSize), [h - 0.15, -0.16, 0]), WOOD_DARK, 0.05, rng));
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
    parts.push(paint(beam(new THREE.Vector3(px, bottom, pz), new THREE.Vector3(px, -0.1, pz), 0.1, 0.09, 6), WOOD_DARK, 0.06, rng));
    const w2 = toWorld(t, px, pz);
    colliders.push({ kind: 'circle', x: w2.x, z: w2.z, r: 0.12, yMin: legs[i] - 0.5, yMax: t.y - 0.25 });
  });
  // Diagonal braces under the deck.
  parts.push(paint(beam(new THREE.Vector3(-h + 0.15, Math.max(legs[0], legs[1]) - t.y + 0.2, -h + 0.15), new THREE.Vector3(h - 0.15, -0.25, -h + 0.15), 0.04, 0.04, 4), WOOD, 0.05, rng));
  parts.push(paint(beam(new THREE.Vector3(h - 0.15, Math.max(legs[2], legs[3]) - t.y + 0.2, h - 0.15), new THREE.Vector3(-h + 0.15, -0.25, h - 0.15), 0.04, 0.04, 4), WOOD, 0.05, rng));
  return { object: meshOf(merge(parts), t), colliders };
};

function logWall(t: PieceTransform, cfg: PieceConfig, door: boolean): PieceBuild {
  const rng = createRng(door ? 41 : 43);
  const h = cfg.cellSize / 2;
  const H = cfg.wallHeight;
  const parts: THREE.BufferGeometry[] = [];
  const logs = 9;
  const doorHalf = 0.5;
  const doorTop = 2.05;
  for (let j = 0; j < logs; j++) {
    const x = -h + 0.11 + (j * (cfg.cellSize - 0.22)) / (logs - 1);
    const inDoor = door && Math.abs(x) < doorHalf;
    const y0 = inDoor ? doorTop : 0;
    const shade = 0.9 + rng() * 0.2;
    const color = new THREE.Color(WOOD).multiplyScalar(shade);
    parts.push(paint(beam(new THREE.Vector3(x, y0, 0), new THREE.Vector3(x, H + 0.08 * rng(), 0), 0.115, 0.105, 6), color, 0.05, rng));
  }
  for (const y of door ? [0.6, doorTop, H - 0.35] : [0.6, H - 0.35]) {
    parts.push(paint(place(new THREE.BoxGeometry(cfg.cellSize, 0.06, 0.26), [0, y, 0]), LASHING, 0.05, rng));
  }
  const colliders: Shape[] = door
    ? [aabb(t, -h, -doorHalf, 0, H, -0.14, 0.14), aabb(t, doorHalf, h, 0, H, -0.14, 0.14), aabb(t, -doorHalf, doorHalf, doorTop, H, -0.14, 0.14)]
    : [aabb(t, -h, h, 0, H, -0.14, 0.14)];
  return { object: meshOf(merge(parts), t), colliders };
}

const roof: PieceBuilder = (t, cfg) => {
  const rng = createRng(51);
  const half = cfg.cellSize / 2 + 0.35;
  const cone = new THREE.ConeGeometry(half * Math.SQRT2, 1.1, 4, 1);
  cone.rotateY(Math.PI / 4);
  cone.translate(0, 0.55, 0);
  const inner = new THREE.ConeGeometry((half - 0.12) * Math.SQRT2, 0.95, 4, 1);
  inner.rotateY(Math.PI / 4);
  inner.translate(0, 0.62, 0);
  const parts = [
    paint(cone, THATCH, 0.12, rng),
    paint(inner, '#b8954c', 0.1, rng),
    paint(place(new THREE.IcosahedronGeometry(0.13, 0), [0, 1.12, 0]), '#8f7440', 0.1, rng),
  ];
  return { object: meshOf(merge(parts), t), colliders: [] };
};

const steps: PieceBuilder = (t, cfg) => {
  const rng = createRng(61);
  const h = cfg.cellSize / 2;
  const drop = Math.max(0.2, t.params.drop ?? 1.2);
  const parts: THREE.BufferGeometry[] = [];
  for (const x of [-0.75, 0.75]) {
    parts.push(paint(beam(new THREE.Vector3(x, -0.05, -h), new THREE.Vector3(x, -drop - 0.05, h), 0.07, 0.07, 4), WOOD_DARK, 0.05, rng));
  }
  const n = Math.max(2, Math.round(drop / 0.26));
  for (let j = 0; j < n; j++) {
    const f = (j + 0.5) / n;
    parts.push(paint(place(new THREE.BoxGeometry(1.6, 0.06, cfg.cellSize / n + 0.06), [0, -drop * f, -h + cfg.cellSize * f]), j % 2 ? PLANK_A : PLANK_B, 0.06, rng));
  }
  // Rises towards local -z (the platform edge).
  const c = Math.round(Math.cos(t.rot));
  const s = Math.round(Math.sin(t.rot));
  const box = aabb(t, -0.8, 0.8, 0, 0, -h, h) as Extract<Shape, { kind: 'box' }>;
  // Local -z in world: (-s, -c).
  const axis: 'x' | 'z' = s !== 0 ? 'x' : 'z';
  const dir = (axis === 'x' ? -s : -c) as 1 | -1;
  return {
    object: meshOf(merge(parts), t),
    colliders: [{ kind: 'ramp', minX: box.minX, maxX: box.maxX, minZ: box.minZ, maxZ: box.maxZ, yLow: t.y - drop, yHigh: t.y, axis, dir }],
  };
};

const campfire: PieceBuilder = (t) => {
  const rng = createRng(71);
  const parts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * Math.PI * 2;
    parts.push(paint(place(new THREE.DodecahedronGeometry(0.14, 0), [Math.cos(a) * 0.5, 0.06, Math.sin(a) * 0.5], [rng(), rng(), 0], [1.2, 0.8, 1]), '#7f7a72', 0.12, rng));
  }
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2;
    parts.push(paint(beam(new THREE.Vector3(Math.cos(a) * 0.38, 0.02, Math.sin(a) * 0.38), new THREE.Vector3(0, 0.55, 0), 0.05, 0.03, 5), i % 2 ? '#5b4330' : '#4a3626', 0.06, rng));
  }
  parts.push(paint(place(new THREE.CylinderGeometry(0.32, 0.36, 0.04, 8), [0, 0.01, 0]), '#2a2420', 0.1, rng));
  const group = new THREE.Group();
  group.add(meshOf(merge(parts), { ...t, x: 0, y: 0, z: 0, rot: 0 }));
  const fire = new THREE.Group();
  const flameMat = (color: string, opacity: number) =>
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false });
  const outer = new THREE.Mesh(new THREE.ConeGeometry(0.26, 0.75, 7), flameMat('#ff7a2a', 0.75));
  outer.position.y = 0.38;
  const inner = new THREE.Mesh(new THREE.ConeGeometry(0.14, 0.5, 6), flameMat('#ffd36a', 0.9));
  inner.position.y = 0.3;
  fire.add(outer, inner);
  fire.position.y = 0.05;
  group.add(fire);
  group.position.set(t.x, t.y, t.z);
  group.rotation.y = t.rot;
  return { object: group, colliders: [{ kind: 'circle', x: t.x, z: t.z, r: 0.55, yMin: t.y - 0.2, yMax: t.y + 0.45 }], fire };
};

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
