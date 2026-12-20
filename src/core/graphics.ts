export type QualityLevel = 'low' | 'medium' | 'high' | 'ultra';

/** What each quality level costs. Every value can change while the game runs. */
export interface QualitySettings {
  /** Upper limit for the device pixel ratio. */
  maxPixelRatio: number;
  /** Share of that resolution to draw at; below 1 the browser scales the picture up. */
  renderScale: number;
  /** Lower the resolution further while the game runs slowly (see ResolutionGovernor). */
  adaptive: boolean;
  /** Multisampling of the HDR scene buffer. */
  msaaSamples: number;
  /** Shadow map side in texels, per cascade. */
  shadowMapSize: number;
  /** How far from the camera the sun still casts shadows, in metres. */
  shadowDistance: number;
  /** Multiplies the distance up to which detailed models and small plants are drawn. */
  modelDetail: number;
  /** Share of the grass field that is drawn, 0..1. */
  grassDensity: number;
  /** Share of the jungle's undergrowth that is drawn, 0..1. */
  undergrowth: number;
  /** Soft shade where surfaces meet; at half resolution it costs about a third. */
  ambientOcclusion: 'off' | 'half' | 'full';
  /** Glow around bright things. */
  bloom: boolean;
  /** The island mirrored in the sea: it draws the big things a second time. */
  reflections: boolean;
}

export const QUALITY: Record<QualityLevel, QualitySettings> = {
  low: { maxPixelRatio: 1, renderScale: 0.75, adaptive: true, msaaSamples: 2, shadowMapSize: 1024, shadowDistance: 70, modelDetail: 0.5, grassDensity: 0.25, undergrowth: 0.25, ambientOcclusion: 'off', bloom: false, reflections: false },
  medium: { maxPixelRatio: 1.5, renderScale: 1, adaptive: true, msaaSamples: 4, shadowMapSize: 2048, shadowDistance: 130, modelDetail: 0.75, grassDensity: 0.6, undergrowth: 0.6, ambientOcclusion: 'half', bloom: true, reflections: false },
  high: { maxPixelRatio: 2, renderScale: 1, adaptive: true, msaaSamples: 4, shadowMapSize: 3072, shadowDistance: 220, modelDetail: 1, grassDensity: 1, undergrowth: 1, ambientOcclusion: 'full', bloom: true, reflections: true },
  ultra: { maxPixelRatio: 2, renderScale: 1, adaptive: false, msaaSamples: 4, shadowMapSize: 4096, shadowDistance: 280, modelDetail: 1.6, grassDensity: 1, undergrowth: 1, ambientOcclusion: 'full', bloom: true, reflections: true },
};

export const QUALITY_LEVELS = Object.keys(QUALITY) as QualityLevel[];
const DEFAULT_LEVEL: QualityLevel = 'medium';
const STORAGE_KEY = 'scratch_builder.graphics.v1';

/** Graphics cards of their own, by the names browsers report. */
const DEDICATED = /nvidia|geforce|quadro|radeon (rx|pro)|\barc\b/i;

/** The level to start with on a graphics card, given its name. */
export function suggestLevel(gpu: string): QualityLevel {
  return DEDICATED.test(gpu) ? 'high' : DEFAULT_LEVEL;
}

export function isQualityLevel(value: unknown): value is QualityLevel {
  return typeof value === 'string' && Object.hasOwn(QUALITY, value);
}

/**
 * The player's graphics quality. It belongs to the device rather than to an
 * island, so it's stored apart from saves.
 */
export class GraphicsSettings {
  private current: QualityLevel;
  /** Whether the player, or the URL, picked the level. */
  private chosen: boolean;
  private listeners = new Set<(settings: QualitySettings) => void>();

  /** `override` (from the URL) wins over the stored choice, and isn't stored. */
  constructor(override?: string | null) {
    const picked = isQualityLevel(override) ? override : readStored();
    this.chosen = picked !== null;
    this.current = picked ?? DEFAULT_LEVEL;
  }

  get level(): QualityLevel {
    return this.current;
  }

  get settings(): QualitySettings {
    return QUALITY[this.current];
  }

  /** Use this level until the player picks one. It isn't stored: the next start may be on another graphics card. */
  suggest(level: QualityLevel): void {
    if (!this.chosen) this.change(level);
  }

  set(level: QualityLevel): void {
    this.chosen = true;
    try {
      localStorage.setItem(STORAGE_KEY, level);
    } catch {
      // Private browsing: the choice just lasts for this session.
    }
    this.change(level);
  }

  private change(level: QualityLevel): void {
    if (level === this.current) return;
    this.current = level;
    for (const fn of this.listeners) fn(this.settings);
  }

  /** Calls `fn` now and after every change. Returns a function that stops it. */
  apply(fn: (settings: QualitySettings) => void): () => void {
    this.listeners.add(fn);
    fn(this.settings);
    return () => this.listeners.delete(fn);
  }
}

function readStored(): QualityLevel | null {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return isQualityLevel(stored) ? stored : null;
  } catch {
    return null;
  }
}
