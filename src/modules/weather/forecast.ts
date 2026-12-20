import { smoothstep } from '../../core/math';
import { createRng } from '../../core/rng';

/** The weather at one moment, every value 0..1. */
export interface Forecast {
  /** 0 is a fair sky with some clouds, 1 is fully overcast. */
  clouds: number;
  rain: number;
  /** Strong wind, high waves and lightning. */
  storm: number;
}

export const CLEAR: Forecast = { clouds: 0, rain: 0, storm: 0 };
const PRESETS: Record<string, Forecast> = {
  clear: CLEAR,
  cloudy: { clouds: 0.8, rain: 0, storm: 0 },
  rain: { clouds: 1, rain: 0.7, storm: 0.15 },
  storm: { clouds: 1, rain: 1, storm: 1 },
};

export const presetWeather = (name?: string | null): Forecast | undefined => (name && Object.hasOwn(PRESETS, name) ? PRESETS[name] : undefined);

/** How long weather systems take to pass, in game hours. */
const SYSTEM_HOURS = 6;
/** Newcomers get fair weather until this much time has passed (a new game starts at hour 7). */
const FAIR_UNTIL = 14;

/** Smooth 1-D noise in 0..1 through one random value per step. */
function noise(seed: number, t: number): number {
  const at = (i: number) => createRng((seed ^ Math.imul(i, 0x9e3779b1)) >>> 0)();
  const i = Math.floor(t);
  const f = t - i;
  const s = f * f * (3 - 2 * f);
  return at(i) * (1 - s) + at(i + 1) * s;
}

/**
 * The weather at a time on an island. It depends on nothing else, so sleeping
 * skips it ahead correctly and saves don't need to store it.
 */
export function forecast(seed: number, totalHours: number): Forecast {
  const pressure = noise(seed ^ 0x57a7, totalHours / SYSTEM_HOURS) * 0.8 + noise(seed ^ 0x1c3d, totalHours / 1.7) * 0.2;
  const s = pressure * smoothstep(FAIR_UNTIL - 3, FAIR_UNTIL + 3, totalHours);
  return { clouds: smoothstep(0.48, 0.7, s), rain: smoothstep(0.66, 0.82, s), storm: smoothstep(0.76, 0.88, s) };
}
