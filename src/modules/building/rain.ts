import type { ItemStack } from '../../content/types';

/** Game hours of heavy rain that put a fire out (about 8 real seconds), and of dry weather that make up for it. */
const DOUSE_HOURS = 0.2;
const DRY_HOURS = 0.4;
/** Less rain than this is only a drizzle. */
const DRIZZLE = 0.05;
/** Long jumps in time, such as a night's sleep, are gone through in steps of this many hours. */
const STEP_HOURS = 0.1;

/**
 * How soaked an uncovered fire is after the time from `from` to `to` (game
 * hours): 0 burns well, 1 is out. It stays at 1 once reached, since fires
 * don't light themselves again.
 */
export function soakFire(soaked: number, from: number, to: number, rainAt: (hours: number) => number): number {
  for (let t = from; t < to && soaked < 1; t += STEP_HOURS) {
    const hours = Math.min(STEP_HOURS, to - t);
    const rain = rainAt(t + hours / 2);
    soaked = rain > DRIZZLE ? soaked + (rain * hours) / DOUSE_HOURS : Math.max(0, soaked - hours / DRY_HOURS);
  }
  return Math.min(1, soaked);
}

/** Water (in drinks) in an open basin after the time from `from` to `to`, filling `perHour` in the heaviest rain. */
export function collectRain(water: number, from: number, to: number, rainAt: (hours: number) => number, perHour: number, capacity: number): number {
  for (let t = from; t < to && water < capacity; t += STEP_HOURS) {
    const hours = Math.min(STEP_HOURS, to - t);
    const rain = rainAt(t + hours / 2);
    if (rain > DRIZZLE) water += rain * hours * perHour;
  }
  return Math.min(capacity, water);
}

/** Wear per game hour of full storm: without repairs, thatch lasts roughly two weeks. */
const WEAR_PER_STORM_HOUR = 0.05;
/** Weaker wind than this does no harm. */
const BREEZE = 0.2;

/** How worn thatch is (0 new, 1 blown apart) after the storms between `from` and `to`. */
export function wearThatch(wear: number, from: number, to: number, stormAt: (hours: number) => number): number {
  for (let t = from; t < to && wear < 1; t += STEP_HOURS) {
    const hours = Math.min(STEP_HOURS, to - t);
    const storm = stormAt(t + hours / 2);
    if (storm > BREEZE) wear += storm * hours * WEAR_PER_STORM_HOUR;
  }
  return Math.min(1, wear);
}

/** What repairing takes: a share of the full cost, at least one of each item. */
export function repairCost(full: readonly ItemStack[], wear: number): ItemStack[] {
  return full.map((s) => ({ item: s.item, count: Math.max(1, Math.ceil(s.count * wear)) }));
}
