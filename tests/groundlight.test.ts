import { describe, expect, it } from 'vitest';
import { cloudCoverAt, ShadeMap } from '../src/world/groundLight';

describe('Ground light', () => {
  it('adds shade where things overlap and takes it away exactly', () => {
    const map = new ShadeMap();
    expect(map.at(10, 10)).toBe(1);
    const undoA = map.add(10, 10, 3, 0.4);
    const one = map.at(10, 10);
    const undoB = map.add(11, 10, 3, 0.4);
    expect(one).toBeLessThan(0.7);
    expect(map.at(10, 10)).toBeLessThan(one);
    expect(map.at(20, 10)).toBe(1);
    undoB();
    expect(map.at(10, 10)).toBeCloseTo(one, 4);
    undoA();
    undoA(); // harmless
    expect(map.at(10, 10)).toBeCloseTo(1, 4);
  });

  it('has drifting clouds with clear sky between them, and none for a set sun', () => {
    const noon = { x: 0, y: 1, z: 0.3 };
    const cover = Array.from({ length: 2000 }, (_, i) => cloudCoverAt(0, 0, i * 40, noon));
    const share = (test: (c: number) => boolean) => cover.filter(test).length / cover.length;
    // Fair weather: the sun is out more often than not.
    expect(share((c) => c > 0.5)).toBeGreaterThan(0.08);
    expect(share((c) => c > 0.5)).toBeLessThan(0.35);
    expect(share((c) => c === 0)).toBeGreaterThan(0.4);
    expect(cloudCoverAt(0, 0, 100, { x: 1, y: 0, z: 0 })).toBe(0);
  });
});
