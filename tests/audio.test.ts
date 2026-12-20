import { describe, expect, it } from 'vitest';
import type { MediaManifest } from '../src/assets/AssetLibrary';
import { soundMix, strideLength, type Surroundings } from '../src/modules/audio/mix';

const noonBeach: Surroundings = { sea: 5, altitude: 1, biome: 'beach', daylight: 1, hours: 12, fire: Infinity, rain: 0, storm: 0 };

describe('Sound mix', () => {
  it('fades the surf with distance but never quite loses it', () => {
    const surf = (sea: number) => soundMix({ ...noonBeach, sea }).surf;
    expect(surf(0)).toBe(1);
    expect(surf(20)).toBeLessThan(surf(5));
    expect(surf(150)).toBeGreaterThan(0);
    expect(surf(150)).toBeLessThan(0.15);
  });

  it('has birds by day and crickets at night, both loudest in the jungle', () => {
    const day = soundMix({ ...noonBeach, biome: 'jungle' });
    const night = soundMix({ ...noonBeach, biome: 'jungle', daylight: 0, hours: 23 });
    expect(day.birds).toBeGreaterThan(soundMix(noonBeach).birds);
    expect(day.crickets).toBe(0);
    expect(night.birds).toBe(0);
    expect(night.crickets).toBe(1);
  });

  it('hears a campfire only close by', () => {
    expect(soundMix({ ...noonBeach, fire: 1 }).fire).toBeGreaterThan(0.6);
    expect(soundMix({ ...noonBeach, fire: 16 }).fire).toBe(0);
    expect(soundMix(noonBeach).fire).toBe(0);
  });

  it('stays within 0..1 everywhere', () => {
    for (const biome of ['deep', 'shallows', 'beach', 'grass', 'jungle', 'rock'] as const)
      for (const hours of [0, 5.5, 7, 12, 18.5, 23])
        for (const sea of [0, 30, 150])
          for (const v of Object.values(soundMix({ sea, altitude: 30, biome, daylight: hours > 6 && hours < 18 ? 1 : 0, hours, fire: 0, rain: 1, storm: 1 }))) {
            expect(v).toBeGreaterThanOrEqual(0);
            expect(v).toBeLessThanOrEqual(1);
          }
  });

  it('takes longer steps when running', () => {
    expect(strideLength(7.2)).toBeGreaterThan(strideLength(4.4));
  });
});

describe('Media files', () => {
  it('all exist, and everything used is credited', () => {
    const files = Object.keys(import.meta.glob('../public/assets/media/*')).map((f) => f.replace('../public/assets/', ''));
    const [media] = Object.values(import.meta.glob<MediaManifest>('../public/assets/media/media.json', { eager: true, import: 'default' }));
    for (const sound of Object.values(media.sounds)) for (const url of sound.urls) expect(files).toContain(url);
    expect(files).toContain(media.stars);
    for (const c of media.credits) expect(c.title && c.author && c.licence && c.url, c.title).toBeTruthy();
  });
});
