import { clamp, smoothstep } from '../../core/math';
import type { Biome } from '../../content/types';

/** What the surroundings sound like from where the player stands. */
export interface Surroundings {
  /** Metres to the nearest sea water (0 when in it). */
  sea: number;
  /** Metres above the sea. */
  altitude: number;
  biome: Biome;
  /** 0 at night, 1 in full day. */
  daylight: number;
  hours: number;
  /** Metres to the nearest burning campfire; Infinity without one. */
  fire: number;
  /** 0..1 */
  rain: number;
  storm: number;
}

/** Loudness 0..1 of each continuous sound. */
export interface Mix {
  surf: number;
  wind: number;
  birds: number;
  crickets: number;
  fire: number;
  rain: number;
}

const GREENERY: Record<Biome, number> = { deep: 0, shallows: 0.05, beach: 0.3, grass: 0.7, jungle: 1, rock: 0.15 };

export function soundMix(s: Surroundings): Mix {
  const green = GREENERY[s.biome];
  // Birds sing most around sunrise.
  const dawn = smoothstep(4.8, 6, s.hours) * (1 - smoothstep(8, 10, s.hours));
  const awake = Math.max(s.daylight, dawn);
  const nearSea = 1 / (1 + (s.sea / 24) ** 1.7);
  return {
    surf: clamp(0.06 + 0.94 * nearSea + 0.2 * s.storm, 0, 1),
    wind: clamp(0.14 + 0.5 * smoothstep(6, 28, s.altitude) + 0.14 * nearSea + 0.15 * s.rain + 0.55 * s.storm, 0, 1),
    birds: green * awake * (0.55 + 0.45 * dawn) * (1 - 0.9 * s.rain),
    crickets: (0.12 + 0.88 * green) * (1 - smoothstep(0, 0.5, s.daylight)) * (1 - dawn) * (1 - 0.8 * s.rain),
    fire: s.fire < 16 ? (1 - s.fire / 16) / (1 + (s.fire / 2.5) ** 2) : 0,
    rain: s.rain,
  };
}

/** Metres between footsteps: longer when running. */
export const strideLength = (speed: number) => 0.7 + 0.16 * speed;
