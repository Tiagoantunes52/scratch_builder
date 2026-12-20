import { describe, expect, it } from 'vitest';
import { collectRain, soakFire } from '../src/modules/building/rain';

describe('Fires in the rain', () => {
  const always = (rain: number) => () => rain;

  it('go out within seconds of heavy rain, and slower in light rain', () => {
    expect(soakFire(0, 10, 10.1, always(1))).toBeGreaterThan(0.4);
    expect(soakFire(0, 10, 10.1, always(1))).toBeLessThan(1);
    expect(soakFire(0, 10, 10.25, always(1))).toBe(1);
    expect(soakFire(0, 10, 10.25, always(0.3))).toBeLessThan(0.5);
  });

  it('burn on through drizzle and dry weather, and recover from a short shower', () => {
    expect(soakFire(0, 0, 48, always(0))).toBe(0);
    expect(soakFire(0, 0, 48, always(0.03))).toBe(0);
    expect(soakFire(0.6, 0, 1, always(0))).toBe(0);
  });

  it('count rain that fell during a long sleep, even when it has stopped by morning', () => {
    const shower = (h: number) => (h > 25 && h < 25.5 ? 1 : 0);
    expect(soakFire(0, 20, 30.5, shower)).toBe(1);
    expect(soakFire(0, 26, 30.5, shower)).toBe(0);
  });

  it('give the same result in many small frames as in one step', () => {
    let soaked = 0;
    for (let i = 0; i < 400; i++) soaked = soakFire(soaked, i * 0.0004, (i + 1) * 0.0004, always(0.8));
    expect(soaked).toBeCloseTo(soakFire(0, 0, 0.16, always(0.8)), 5);
  });
});

describe('Rain catchers', () => {
  const fill = (water: number, hours: number, rain: number) => collectRain(water, 0, hours, () => rain, 3.5, 5);

  it('fill in the rain, up to the brim, and not from drizzle', () => {
    expect(fill(0, 1, 1)).toBeCloseTo(3.5, 5);
    expect(fill(0, 1, 0.5)).toBeCloseTo(1.75, 5);
    expect(fill(4.5, 10, 1)).toBe(5);
    expect(fill(2, 10, 0.03)).toBe(2);
  });

  it('collect the same in many small frames as in one step', () => {
    let water = 0;
    for (let i = 0; i < 500; i++) water = collectRain(water, i * 0.001, (i + 1) * 0.001, () => 0.7, 3.5, 5);
    expect(water).toBeCloseTo(fill(0, 0.5, 0.7), 5);
  });
});
