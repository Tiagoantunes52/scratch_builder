import { afterEach, describe, expect, it } from 'vitest';
import { forecast, presetWeather } from '../src/modules/weather/forecast';
import { seaState, WAVES, waveDisplacement, waveHeight } from '../src/world/waves';

describe('Weather', () => {
  const hours = Array.from({ length: 24 * 40 * 4 }, (_, i) => i / 4);

  it('is the same every time for a seed, and differs between islands', () => {
    expect(hours.map((h) => forecast(7, h))).toEqual(hours.map((h) => forecast(7, h)));
    expect(hours.map((h) => forecast(7, h).rain)).not.toEqual(hours.map((h) => forecast(8, h).rain));
  });

  it('starts fair, and is mostly dry with some rain and the odd storm', () => {
    for (const seed of [1, 42, 1234]) {
      expect(hours.filter((h) => h < 11).every((h) => forecast(seed, h).clouds === 0)).toBe(true);
      const later = hours.filter((h) => h > 24).map((h) => forecast(seed, h));
      const share = (test: (f: (typeof later)[number]) => boolean) => later.filter(test).length / later.length;
      expect(share((f) => f.rain > 0.1)).toBeGreaterThan(0.06);
      expect(share((f) => f.rain > 0.1)).toBeLessThan(0.35);
      expect(share((f) => f.storm > 0.4)).toBeGreaterThan(0.01);
      expect(share((f) => f.storm > 0.4)).toBeLessThan(0.18);
      // It never rains from a clear sky.
      expect(later.every((f) => f.rain === 0 || f.clouds > 0.6)).toBe(true);
    }
  });

  it('changes gradually', () => {
    for (let h = 20; h < 400; h += 0.05) expect(Math.abs(forecast(3, h + 0.05).rain - forecast(3, h).rain)).toBeLessThan(0.2);
  });

  it('only knows its own presets', () => {
    expect(presetWeather('storm')?.storm).toBe(1);
    expect(presetWeather('toString')).toBeUndefined();
    expect(presetWeather(null)).toBeUndefined();
  });

  describe('storm waves', () => {
    afterEach(() => void (seaState.scale = 1));

    it('never fold over, and swimmers still ride the surface you see', () => {
      seaState.scale = 2.2;
      expect(WAVES.reduce((s, w) => s + w.steepness, 0) * seaState.scale).toBeLessThan(0.8);
      for (const [x, z, t] of [[3, 7, 0], [-40, 12, 5.5], [100, -60, 33.3]]) {
        const d = waveDisplacement(x, z, t, 10, { x: 0, y: 0, z: 0 });
        expect(Math.abs(waveHeight(x + d.x, z + d.z, t, () => 10) - d.y)).toBeLessThan(0.05);
      }
    });
  });
});
