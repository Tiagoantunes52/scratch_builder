import { describe, expect, it } from 'vitest';
import { MAX_WAVE_HEIGHT, WAVES, waveAmplitudeScale, waveDisplacement, waveHeight } from '../src/world/waves';

describe('Waves', () => {
  it('keep crests from folding over (total steepness < 1)', () => {
    expect(WAVES.reduce((s, w) => s + w.steepness, 0)).toBeLessThan(1);
    expect(MAX_WAVE_HEIGHT).toBeGreaterThan(0.2);
    expect(MAX_WAVE_HEIGHT).toBeLessThan(1.5);
  });

  it('are calm in the lagoon and bigger at sea', () => {
    expect(waveAmplitudeScale(1)).toBeLessThan(0.2);
    expect(waveAmplitudeScale(12)).toBeCloseTo(1, 5);
  });

  it('height lookup matches the displaced surface the shader draws', () => {
    const depth = () => 10;
    for (const [x, z, t] of [
      [3, 7, 0],
      [-40, 12, 5.5],
      [100, -60, 33.3],
    ]) {
      // A grid vertex at (x, z) moves to (x + dx, z + dz) at height dy …
      const d = waveDisplacement(x, z, t, depth(), { x: 0, y: 0, z: 0 });
      // … so asking for the height at that moved spot must give dy back.
      expect(waveHeight(x + d.x, z + d.z, t, depth)).toBeCloseTo(d.y, 2);
    }
  });

  it('move over time', () => {
    const a = waveHeight(5, 5, 0, () => 10);
    const b = waveHeight(5, 5, 1.3, () => 10);
    expect(a).not.toBeCloseTo(b, 2);
  });
});
