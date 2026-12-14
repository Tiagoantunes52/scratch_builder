import * as THREE from 'three';
import type { BuildableDef, PlacementKind } from '../../content/types';
import type { GameConfig } from '../../config';
import type { WorldService } from '../../services';
import type { RayHit } from '../../world/Physics';
import type { PieceParams } from '../../world/models/pieces';
import { BuildGrid, cellCentre, cellOf, edgeInfo, nearestEdge, type Cell } from './BuildGrid';

export interface Placement {
  valid: boolean;
  reason?: string;
  x: number;
  y: number;
  z: number;
  rot: number;
  params: PieceParams;
  cell?: Cell;
  edge?: string;
  /** For steps: the cell they lead into. */
  outward?: Cell;
  /** Changes when the ghost needs rebuilding (different cell, height…). */
  signature: string;
}

export interface PlacementContext {
  def: BuildableDef;
  hit: RayHit;
  /** Ray direction, used to nudge the hit point into what was hit. */
  dir: THREE.Vector3;
  grid: BuildGrid;
  world: WorldService;
  config: GameConfig;
  /** User rotation for free placement (radians). */
  userRot: number;
  player: THREE.Vector3;
}

export type PlacementStrategy = (c: PlacementContext) => Placement;

const round = (v: number, step = 0.05) => Math.round(v / step) * step;
const invalid = (base: Omit<Placement, 'valid' | 'reason'>, reason: string): Placement => ({ ...base, valid: false, reason });

/** Campfire, lean-to: anywhere on dry, fairly flat ground. */
const free: PlacementStrategy = (c) => {
  const { x, z } = c.hit.point;
  const hf = c.world.heightfield;
  const y = hf.heightAt(x, z);
  const base = { x, y, z, rot: c.userRot, params: {}, signature: 'free' };
  if (c.hit.collider) return invalid(base, 'Must be placed on the ground');
  if (y < c.config.time.tideAmplitude + 0.1) return invalid(base, 'The tide would reach it here');
  if (hf.slopeAt(x, z) > 0.45) return invalid(base, 'Too steep');
  const { spring } = c.world.island;
  if (Math.hypot(x - spring.x, z - spring.z) < spring.radius + 1.2) return invalid(base, 'Too close to the spring');
  const r = c.def.id === 'lean_to' ? 1.5 : 0.8;
  if (c.world.physics.overlapsCircle(x, z, r, y - 0.3, y + 2)) return invalid(base, 'Something is in the way');
  if (Math.hypot(c.player.x - x, c.player.z - z) < r * 0.6) return invalid(base, "You're standing there");
  return { ...base, valid: true };
};

/** Stilt platform tile on the grid; snaps to neighbouring tiles' height. */
const platform: PlacementStrategy = (c) => {
  const C = c.config.building.cellSize;
  const b = c.config.building;
  const p = c.hit.point.clone().addScaledVector(c.dir, 0.02);
  const [i, k] = cellOf(p.x, p.z, C);
  const centre = cellCentre(i, k, C);
  const hf = c.world.heightfield;
  const inset = 0.15;
  const legXZ: Array<[number, number]> = [
    [i * C + inset, k * C + inset],
    [(i + 1) * C - inset, k * C + inset],
    [i * C + inset, (k + 1) * C - inset],
    [(i + 1) * C - inset, (k + 1) * C - inset],
  ];
  const legs = legXZ.map(([x, z]) => hf.heightAt(x, z));
  const ground = [...legs, hf.heightAt(centre.x, centre.z)];
  const maxG = Math.max(...ground);
  const minG = Math.min(...ground);
  const neighbour = c.grid.neighbourTop(i, k);
  const top = neighbour ?? round(Math.max(maxG + b.stiltClearance, b.minDeckAboveSea));
  const base = { x: centre.x, y: top, z: centre.z, rot: 0, params: { legs }, cell: [i, k] as Cell, signature: `p:${i}:${k}:${top}` };
  if (!c.grid.isCellFree(i, k)) return invalid(base, 'Already built here');
  if (maxG > top - 0.35) return invalid(base, 'The ground is too high here');
  if (top - minG > b.maxStiltLength) return invalid(base, 'Too high above the ground or seabed');
  // Trees, rocks and other pieces in the footprint.
  const h = C / 2;
  const inFootprint = c.world.physics.ownersInBox({ x: i * C, y: minG - 1, z: k * C }, { x: (i + 1) * C, y: top + 3, z: (k + 1) * C });
  if (inFootprint.some((o) => o.startsWith('node:'))) return invalid(base, 'A tree or rock is in the way');
  if (c.world.physics.overlapsCircle(centre.x, centre.z, h * 0.9, top - 0.3, top + 0.1, (o) => !!o?.startsWith('node:'))) {
    return invalid(base, 'Something is in the way');
  }
  if (Math.abs(c.player.x - centre.x) < h + 0.3 && Math.abs(c.player.z - centre.z) < h + 0.3 && c.player.y < top - 0.2) {
    return invalid(base, "You're standing there");
  }
  return { ...base, valid: true };
};

/** Walls and doorways: the nearest platform edge. */
const edge: PlacementStrategy = (c) => {
  const C = c.config.building.cellSize;
  const p = c.hit.point.clone().addScaledVector(c.dir, 0.02);
  const { key } = nearestEdge(p.x, p.z, C);
  const info = edgeInfo(key, C);
  const platforms = c.grid.edgePlatforms(key);
  const top = platforms.length ? Math.max(...platforms.map((pl) => pl.entry.top)) : c.world.heightfield.heightAt(info.x, info.z);
  const base = { x: info.x, y: top, z: info.z, rot: info.axis === 'x' ? 0 : Math.PI / 2, params: {}, edge: key, signature: `e:${key}:${top}` };
  if (platforms.length === 0) return invalid(base, 'Walls go on the edge of a stilt platform');
  if (c.grid.edges.has(key)) return invalid(base, 'Already built here');
  return { ...base, valid: true };
};

/** Roof: on top of a platform tile, at wall height. */
const roof: PlacementStrategy = (c) => {
  const C = c.config.building.cellSize;
  // Players point at walls or the deck: try the cell at the hit, then further
  // along the ray (inside the house), and pick the first free platform tile.
  const cells = [0.02, 0.6, 1.2, 1.8].map((d) => cellOf(c.hit.point.x + c.dir.x * d, c.hit.point.z + c.dir.z * d, C));
  const [i, k] =
    cells.find(([ci, ck]) => c.grid.platformAt(ci, ck) && !c.grid.roofs.has(`${ci},${ck}`)) ??
    cells.find(([ci, ck]) => c.grid.platformAt(ci, ck)) ??
    cells[0];
  const centre = cellCentre(i, k, C);
  const pl = c.grid.platformAt(i, k);
  const y = (pl?.top ?? c.world.heightfield.heightAt(centre.x, centre.z)) + c.config.building.wallHeight;
  const base = { x: centre.x, y, z: centre.z, rot: 0, params: {}, cell: [i, k] as Cell, signature: `r:${i}:${k}:${y}` };
  if (!pl) return invalid(base, 'Roofs go above a stilt platform');
  if (c.grid.roofs.has(`${i},${k}`)) return invalid(base, 'Already has a roof');
  return { ...base, valid: true };
};

/** Steps: from a platform edge down into the empty cell beyond it. */
const ramp: PlacementStrategy = (c) => {
  const C = c.config.building.cellSize;
  const p = c.hit.point.clone().addScaledVector(c.dir, 0.02);
  const { key } = nearestEdge(p.x, p.z, C);
  const info = edgeInfo(key, C);
  const platforms = c.grid.edgePlatforms(key);
  const fallback = { x: info.x, y: c.world.heightfield.heightAt(info.x, info.z), z: info.z, rot: 0, params: {}, edge: key, signature: `s:${key}:none` };
  if (platforms.length !== 1) {
    return invalid(fallback, platforms.length === 0 ? 'Steps go on the edge of a stilt platform' : 'Steps need open ground on one side');
  }
  const from = platforms[0];
  const outward = info.cells.find((cell) => !(cell[0] === from.cell[0] && cell[1] === from.cell[1]))!;
  const centre = cellCentre(outward[0], outward[1], C);
  const ox = Math.sign(centre.x - info.x);
  const oz = Math.sign(centre.z - info.z);
  const farX = info.x + ox * C;
  const farZ = info.z + oz * C;
  const groundFar = c.world.heightfield.heightAt(farX, farZ);
  const top = from.entry.top;
  const drop = round(top - groundFar);
  const base = { x: centre.x, y: top, z: centre.z, rot: Math.atan2(ox, oz), params: { drop }, edge: key, outward, signature: `s:${key}:${drop}` };
  if (c.grid.edges.has(key)) return invalid(base, 'Already built here');
  if (!c.grid.isCellFree(outward[0], outward[1])) return invalid(base, 'Blocked by another piece');
  if (drop > c.config.building.maxRampDrop) return invalid(base, 'Too high, build closer to the ground');
  if (drop < 0.15) return invalid(base, 'The ground is too high here');
  return { ...base, valid: true };
};

const STRATEGIES: Record<PlacementKind, PlacementStrategy> = { free, platform, edge, roof, ramp };

export function getPlacementStrategy(kind: PlacementKind): PlacementStrategy {
  return STRATEGIES[kind];
}
