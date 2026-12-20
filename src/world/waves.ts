/**
 * Ocean waves (Gerstner waves). The same numbers drive the water shader and
 * the CPU-side height lookup, so the player, and later anything floating,
 * rides exactly the surface you see.
 */

export interface Wave {
  /** Travel direction on the XZ plane (normalised below). */
  dirX: number;
  dirZ: number;
  /** 0..1, how sharp the crests are. The sum over all waves must stay < 1. */
  steepness: number;
  /** Crest-to-crest distance in metres. */
  wavelength: number;
}

const RAW: Wave[] = [
  { dirX: 1.0, dirZ: 0.35, steepness: 0.08, wavelength: 42 },
  { dirX: 0.65, dirZ: 0.9, steepness: 0.065, wavelength: 23 },
  { dirX: -0.35, dirZ: 1.0, steepness: 0.055, wavelength: 12 },
  { dirX: 0.9, dirZ: -0.55, steepness: 0.045, wavelength: 6.5 },
  { dirX: -0.8, dirZ: -0.3, steepness: 0.04, wavelength: 3.4 },
];

export const WAVES: Wave[] = RAW.map((w) => {
  const len = Math.hypot(w.dirX, w.dirZ);
  return { ...w, dirX: w.dirX / len, dirZ: w.dirZ / len };
});

export const WAVE_GRAVITY = 9.8;

/** Set by the weather: a storm scales every wave up. The water shader uses the same number. */
export const seaState = { scale: 1 };

/**
 * Waves calm down in shallow water: the lagoon only ripples, the open sea
 * beyond the reef swells. (Same formula as in the water shader.)
 */
export function waveAmplitudeScale(depth: number): number {
  return 0.12 + 0.88 * smooth(1.5, 9, depth);
}

/** Less sideways motion near the shore, so water doesn't slide over the sand. */
export function waveHorizontalScale(depth: number): number {
  return smooth(0.2, 2.5, depth);
}

function smooth(a: number, b: number, v: number) {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** Displacement of the surface point that starts at (x, z). */
export function waveDisplacement(x: number, z: number, time: number, depth: number, out = { x: 0, y: 0, z: 0 }) {
  const amp = waveAmplitudeScale(depth) * seaState.scale;
  const hor = waveHorizontalScale(depth);
  out.x = 0;
  out.y = 0;
  out.z = 0;
  for (const w of WAVES) {
    const k = (Math.PI * 2) / w.wavelength;
    const c = Math.sqrt(WAVE_GRAVITY / k);
    const a = (w.steepness * amp) / k;
    const f = k * (w.dirX * x + w.dirZ * z - c * time);
    const cf = Math.cos(f);
    out.x += w.dirX * a * cf * hor;
    out.y += a * Math.sin(f);
    out.z += w.dirZ * a * cf * hor;
  }
  return out;
}

const tmp = { x: 0, y: 0, z: 0 };

/**
 * Wave height above the calm sea level at world point (x, z). Gerstner waves
 * also move water sideways, so we look for the undisturbed point that ends up
 * here (two fixed-point steps are plenty for gentle waves).
 */
export function waveHeight(x: number, z: number, time: number, depthAt: (x: number, z: number) => number): number {
  let px = x;
  let pz = z;
  for (let i = 0; i < 3; i++) {
    waveDisplacement(px, pz, time, depthAt(px, pz), tmp);
    px = x - tmp.x;
    pz = z - tmp.z;
  }
  return waveDisplacement(px, pz, time, depthAt(px, pz), tmp).y;
}

/** Largest crest height possible in deep water (for whitecaps). */
export const MAX_WAVE_HEIGHT = WAVES.reduce((s, w) => s + w.steepness / ((Math.PI * 2) / w.wavelength), 0);
