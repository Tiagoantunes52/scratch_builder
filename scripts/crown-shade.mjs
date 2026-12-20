/**
 * How much sky each point of a plant sees through the leaves around it, worked
 * out once here so the game gets it for free.
 *
 * The leaves are spread over a 3D grid as leaf area per volume. Light passing
 * through a stretch of crown fades with the leaf area in its way (Beer's law,
 * as used for real canopies). Adding that up over all directions gives a
 * point's shade, and the direction most light comes from: lit by that instead
 * of its own tilt, a crown looks like one soft volume rather than loose cards.
 */

/** Leaves at random angles block half their area on average. */
const BLOCKED = 0.5;
const CELLS = 30;

/** Evenly spread directions over a sphere. */
const DIRECTIONS = Array.from({ length: 40 }, (_, i) => {
  const y = 1 - (2 * (i + 0.5)) / 40;
  const r = Math.sqrt(1 - y * y);
  const a = i * Math.PI * (3 - Math.sqrt(5));
  return [Math.cos(a) * r, y, Math.sin(a) * r];
});

/** `leaves`: primitives as { pos, idx }. `strength` scales how dense the crown counts as. */
export function crownVolume(leaves, strength = 1) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const m of leaves) {
    for (const v of m.idx) {
      for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k], m.pos[v * 3 + k]);
        max[k] = Math.max(max[k], m.pos[v * 3 + k]);
      }
    }
  }
  const size = Math.max(...max.map((x, k) => x - min[k]));
  if (!(size > 0)) return null;
  const cell = size / CELLS;
  const n = max.map((x, k) => Math.ceil((x - min[k]) / cell) + 1);
  let grid = new Float32Array(n[0] * n[1] * n[2]);
  const at = (x, y, z) => (z * n[1] + y) * n[0] + x;
  for (const m of leaves) {
    for (let t = 0; t < m.idx.length; t += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => m.idx[t + k] * 3);
      const e = [0, 1, 2].map((k) => m.pos[b + k] - m.pos[a + k]);
      const f = [0, 1, 2].map((k) => m.pos[c + k] - m.pos[a + k]);
      const area = Math.hypot(e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]) / 2;
      const p = [0, 1, 2].map((k) => Math.floor(((m.pos[a + k] + m.pos[b + k] + m.pos[c + k]) / 3 - min[k]) / cell));
      grid[at(...p)] += (area / cell ** 3) * strength;
    }
  }
  grid = blur(grid, n, at);

  const density = (x, y, z) => (x < 0 || y < 0 || z < 0 || x >= n[0] || y >= n[1] || z >= n[2] ? 0 : grid[at(x, y, z)]);
  return {
    /** `shade`: 0 in the open, 1 in the dark; `open`: the direction most light comes from. */
    look(px, py, pz) {
      const g = [(px - min[0]) / cell, (py - min[1]) / cell, (pz - min[2]) / cell];
      let light = 0;
      let total = 0;
      const open = [0, 0, 0];
      for (const d of DIRECTIONS) {
        let blocked = 0;
        // Start a little away, or every leaf would stand in its own shade.
        for (let s = 0.8; s < CELLS * 1.8 && blocked < 8; s++) {
          blocked += density(Math.floor(g[0] + d[0] * s), Math.floor(g[1] + d[1] * s), Math.floor(g[2] + d[2] * s)) * cell * BLOCKED;
        }
        const through = Math.exp(-blocked);
        // The sky gives most of the light, the ground some.
        const weight = 0.25 + 0.75 * Math.max(0, d[1] * 0.5 + 0.5);
        light += through * weight;
        total += weight;
        for (let k = 0; k < 3; k++) open[k] += d[k] * through;
      }
      const l = Math.hypot(...open);
      return { shade: 1 - light / total, open: l > 1e-4 ? open.map((x) => x / l) : [0, 1, 0] };
    },
  };
}

/** Average with the neighbours, so the grid doesn't show. */
function blur(grid, n, at) {
  const out = new Float32Array(grid.length);
  for (let z = 0; z < n[2]; z++) {
    for (let y = 0; y < n[1]; y++) {
      for (let x = 0; x < n[0]; x++) {
        let sum = 0;
        for (let c = -1; c <= 1; c++) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) {
          const [i, j, k] = [x + a, y + b, z + c];
          if (i < 0 || j < 0 || k < 0 || i >= n[0] || j >= n[1] || k >= n[2]) continue;
          sum += grid[at(i, j, k)] * (a ? 1 : 2) * (b ? 1 : 2) * (c ? 1 : 2);
        }
        out[at(x, y, z)] = sum / 64;
      }
    }
  }
  return out;
}

/**
 * Adds `shade` (one value per vertex) to a primitive. For leaves, `bend` (0..1)
 * also turns the normals towards the light's main direction.
 */
export function shadePrim(m, volume, bend = 0) {
  const count = m.pos.length / 3;
  const shade = new Float32Array(count);
  const nor = m.nor && Float32Array.from(m.nor);
  for (let v = 0; v < count; v++) {
    const i = v * 3;
    const l = volume.look(m.pos[i], m.pos[i + 1], m.pos[i + 2]);
    shade[v] = Math.min(1, Math.max(0, l.shade));
    if (!nor || !bend) continue;
    const own = [nor[i], nor[i + 1], nor[i + 2]];
    const flip = own[0] * l.open[0] + own[1] * l.open[1] + own[2] * l.open[2] < 0 ? -1 : 1;
    const mixed = own.map((x, k) => x * flip * (1 - bend) + l.open[k] * bend);
    const len = Math.hypot(...mixed) || 1;
    for (let k = 0; k < 3; k++) nor[i + k] = mixed[k] / len;
  }
  return { ...m, nor, shade };
}
