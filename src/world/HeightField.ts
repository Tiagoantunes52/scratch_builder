import type { Biome } from '../content/types';

export const BIOMES: Biome[] = ['deep', 'shallows', 'beach', 'grass', 'jungle', 'rock'];
export const BIOME_INDEX: Record<Biome, number> = { deep: 0, shallows: 1, beach: 2, grass: 3, jungle: 4, rock: 5 };

/** Value used for anything outside the generated area (open ocean). */
export const OCEAN_FLOOR = -14;

/**
 * Square grid of heights centred on the origin. Sampling uses the same
 * triangle split as the terrain mesh, so the player stands exactly on the
 * visible ground.
 */
export class HeightField {
  readonly half: number;
  readonly cell: number;
  readonly verts: number;
  biomes: Uint8Array;

  constructor(
    readonly size: number,
    readonly res: number,
    readonly heights: Float32Array,
  ) {
    this.half = size / 2;
    this.cell = size / res;
    this.verts = res + 1;
    this.biomes = new Uint8Array(this.verts * this.verts);
  }

  index(ix: number, iz: number): number {
    return iz * this.verts + ix;
  }

  vertexX(ix: number): number {
    return -this.half + ix * this.cell;
  }

  vertexZ(iz: number): number {
    return -this.half + iz * this.cell;
  }

  get(ix: number, iz: number): number {
    return this.heights[this.index(ix, iz)];
  }

  heightAt(x: number, z: number): number {
    const gx = (x + this.half) / this.cell;
    const gz = (z + this.half) / this.cell;
    if (gx < 0 || gz < 0 || gx >= this.res || gz >= this.res) return OCEAN_FLOOR;
    const ix = Math.floor(gx);
    const iz = Math.floor(gz);
    const fx = gx - ix;
    const fz = gz - iz;
    const h00 = this.get(ix, iz);
    const h10 = this.get(ix + 1, iz);
    const h01 = this.get(ix, iz + 1);
    const h11 = this.get(ix + 1, iz + 1);
    // Diagonal from (0,0) to (1,1), matching TerrainMesh triangulation.
    if (fx < fz) return h00 + (h11 - h01) * fx + (h01 - h00) * fz;
    return h00 + (h10 - h00) * fx + (h11 - h10) * fz;
  }

  /** Rise over run of the steepest direction. */
  slopeAt(x: number, z: number): number {
    const e = this.cell;
    const dx = (this.heightAt(x + e, z) - this.heightAt(x - e, z)) / (2 * e);
    const dz = (this.heightAt(x, z + e) - this.heightAt(x, z - e)) / (2 * e);
    return Math.hypot(dx, dz);
  }

  biomeAt(x: number, z: number): Biome {
    const ix = Math.round((x + this.half) / this.cell);
    const iz = Math.round((z + this.half) / this.cell);
    if (ix < 0 || iz < 0 || ix > this.res || iz > this.res) return 'deep';
    return BIOMES[this.biomes[this.index(ix, iz)]];
  }

  inBounds(x: number, z: number, margin = 0): boolean {
    return Math.abs(x) < this.half - margin && Math.abs(z) < this.half - margin;
  }
}
