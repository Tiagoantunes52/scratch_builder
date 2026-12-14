/**
 * Snapping grid for structures (pure logic, unit-tested).
 *
 * Cells are C×C squares: cell (i, k) spans x ∈ [iC, (i+1)C], z ∈ [kC, (k+1)C].
 * Edges are shared between neighbouring cells, so a wall placed between two
 * platforms belongs to both:
 *   "x:i:k" runs along x at z = kC   (between cells (i, k-1) and (i, k))
 *   "z:i:k" runs along z at x = iC   (between cells (i-1, k) and (i, k))
 */

export type Cell = [number, number];

export interface EdgeInfo {
  key: string;
  axis: 'x' | 'z';
  /** Midpoint in world units. */
  x: number;
  z: number;
  cells: [Cell, Cell];
}

export const cellKey = (i: number, k: number) => `${i},${k}`;

export function cellOf(x: number, z: number, size: number): Cell {
  return [Math.floor(x / size), Math.floor(z / size)];
}

export function cellCentre(i: number, k: number, size: number) {
  return { x: (i + 0.5) * size, z: (k + 0.5) * size };
}

export function cellEdges(i: number, k: number): string[] {
  return [`x:${i}:${k}`, `x:${i}:${k + 1}`, `z:${i}:${k}`, `z:${i + 1}:${k}`];
}

export function edgeInfo(key: string, size: number): EdgeInfo {
  const [axis, si, sk] = key.split(':');
  const i = Number(si);
  const k = Number(sk);
  if (axis === 'x') return { key, axis: 'x', x: (i + 0.5) * size, z: k * size, cells: [[i, k - 1], [i, k]] };
  return { key, axis: 'z', x: i * size, z: (k + 0.5) * size, cells: [[i - 1, k], [i, k]] };
}

/** The grid edge closest to a point. */
export function nearestEdge(x: number, z: number, size: number): { key: string; distance: number } {
  const kx = Math.round(z / size);
  const ix = Math.floor(x / size);
  const dX = Math.abs(z - kx * size);
  const iz = Math.round(x / size);
  const kz = Math.floor(z / size);
  const dZ = Math.abs(x - iz * size);
  return dX <= dZ ? { key: `x:${ix}:${kx}`, distance: dX } : { key: `z:${iz}:${kz}`, distance: dZ };
}

export interface PlatformEntry {
  uid: number;
  top: number;
}

export interface EdgeEntry {
  uid: number;
  kind: 'wall' | 'ramp';
  /** For ramps: the cell the steps lead down into. */
  outward?: Cell;
}

export class BuildGrid {
  readonly platforms = new Map<string, PlatformEntry>();
  readonly edges = new Map<string, EdgeEntry>();
  readonly roofs = new Map<string, number>();
  /** Cells covered by a ramp's footprint (no platform can go there). */
  readonly rampCells = new Map<string, number>();

  constructor(readonly size: number) {}

  platformAt(i: number, k: number): PlatformEntry | undefined {
    return this.platforms.get(cellKey(i, k));
  }

  /** Deck height of a neighbouring platform, so new tiles line up. */
  neighbourTop(i: number, k: number): number | null {
    for (const [di, dk] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ]) {
      const p = this.platformAt(i + di, k + dk);
      if (p) return p.top;
    }
    return null;
  }

  /** Platforms on either side of an edge. */
  edgePlatforms(key: string): Array<{ cell: Cell; entry: PlatformEntry }> {
    const info = edgeInfo(key, this.size);
    const out: Array<{ cell: Cell; entry: PlatformEntry }> = [];
    for (const cell of info.cells) {
      const entry = this.platformAt(cell[0], cell[1]);
      if (entry) out.push({ cell, entry });
    }
    return out;
  }

  isCellFree(i: number, k: number): boolean {
    const key = cellKey(i, k);
    return !this.platforms.has(key) && !this.rampCells.has(key);
  }

  addPlatform(i: number, k: number, entry: PlatformEntry) {
    this.platforms.set(cellKey(i, k), entry);
  }

  addEdge(key: string, entry: EdgeEntry) {
    this.edges.set(key, entry);
    if (entry.kind === 'ramp' && entry.outward) this.rampCells.set(cellKey(...entry.outward), entry.uid);
  }

  addRoof(i: number, k: number, uid: number) {
    this.roofs.set(cellKey(i, k), uid);
  }

  /** Remove every grid entry that belongs to a piece. */
  removePiece(uid: number) {
    for (const map of [this.platforms, this.edges] as Array<Map<string, { uid: number }>>) {
      for (const [k, v] of map) if (v.uid === uid) map.delete(k);
    }
    for (const map of [this.roofs, this.rampCells]) {
      for (const [k, v] of map) if (v === uid) map.delete(k);
    }
  }

  /**
   * Pieces that can't stand once the platform at (i, k) is gone: its roof,
   * steps leading from it, and walls with no other platform underneath.
   */
  dependentsOfPlatform(i: number, k: number): number[] {
    const out = new Set<number>();
    const roof = this.roofs.get(cellKey(i, k));
    if (roof !== undefined) out.add(roof);
    for (const e of cellEdges(i, k)) {
      const entry = this.edges.get(e);
      if (!entry) continue;
      if (entry.kind === 'ramp') {
        out.add(entry.uid);
        continue;
      }
      const others = this.edgePlatforms(e).filter((p) => !(p.cell[0] === i && p.cell[1] === k));
      if (others.length === 0) out.add(entry.uid);
    }
    return [...out];
  }
}
