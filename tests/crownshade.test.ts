import { describe, expect, it } from 'vitest';
// @ts-expect-error: a build script without types
import { crownVolume, shadePrim } from '../scripts/crown-shade.mjs';

interface Prim {
  pos: Float32Array;
  nor: Float32Array;
  idx: Uint32Array;
  shade?: Float32Array;
}

/** A ball of small leaves, 2 m across, all facing sideways. */
function ball(leaves: number, size = 0.12): Prim {
  const pos: number[] = [];
  let seed = 1;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  while (pos.length < leaves * 9) {
    const p = [rand() * 2 - 1, rand() * 2 - 1, rand() * 2 - 1];
    if (Math.hypot(...p) > 1) continue;
    pos.push(...p, p[0], p[1] + size, p[2], p[0], p[1], p[2] + size);
  }
  const nor = Float32Array.from({ length: pos.length }, (_, i) => (i % 3 === 0 ? 1 : 0));
  return { pos: Float32Array.from(pos), nor, idx: Uint32Array.from({ length: pos.length / 3 }, (_, i) => i) };
}

describe('Crown shade', () => {
  it('is dark in the middle of a crown, lighter at its edge, and lightest on top', () => {
    const volume = crownVolume([ball(3000)]);
    const shade = (x: number, y: number, z: number) => volume.look(x, y, z).shade as number;
    expect(shade(0, 0, 0)).toBeGreaterThan(0.8);
    expect(shade(0, 1, 0)).toBeLessThan(0.45);
    expect(shade(0, 1, 0)).toBeLessThan(shade(0, -1, 0));
    expect(shade(0, 6, 0)).toBeLessThan(shade(0, 1, 0));
  });

  it('grows with the number of leaves', () => {
    const middle = (leaves: number) => crownVolume([ball(leaves)]).look(0, 0, 0).shade as number;
    expect(middle(200)).toBeLessThan(middle(1000));
    expect(middle(1000)).toBeLessThan(middle(4000));
  });

  it('turns leaf normals outwards, keeps their length, and leaves wood alone', () => {
    const leaves = ball(1500);
    const volume = crownVolume([leaves]);
    const bent: Prim = shadePrim(leaves, volume, 0.8);
    let outwards = 0;
    for (let i = 0; i < bent.pos.length; i += 3) {
      const [x, y, z] = bent.nor.subarray(i, i + 3);
      expect(Math.hypot(x, y, z)).toBeCloseTo(1, 4);
      if (x * bent.pos[i] + y * bent.pos[i + 1] + z * bent.pos[i + 2] > 0) outwards++;
    }
    expect(outwards / (bent.pos.length / 3)).toBeGreaterThan(0.85);
    const wood: Prim = shadePrim(leaves, volume, 0);
    expect(wood.nor).toEqual(leaves.nor);
    expect([...wood.shade!].every((s) => s >= 0 && s <= 1)).toBe(true);
  });

  it('has nothing to say about a plant without leaves', () => {
    expect(crownVolume([])).toBeNull();
  });
});
