export type QualityLevel = 'low' | 'medium' | 'high';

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
}

export const QUALITY: Record<QualityLevel, QualitySettings> = {
  low: { maxPixelRatio: 1, renderScale: 0.75, adaptive: true, msaaSamples: 2, shadowMapSize: 1024, shadowDistance: 70, modelDetail: 0.5, grassDensity: 0.25 },
  medium: { maxPixelRatio: 1.5, renderScale: 1, adaptive: true, msaaSamples: 4, shadowMapSize: 2048, shadowDistance: 130, modelDetail: 0.75, grassDensity: 0.6 },
  high: { maxPixelRatio: 2, renderScale: 1, adaptive: false, msaaSamples: 4, shadowMapSize: 3072, shadowDistance: 220, modelDetail: 1, grassDensity: 1 },
};

export const QUALITY_LEVELS = Object.keys(QUALITY) as QualityLevel[];
const DEFAULT_LEVEL: QualityLevel = 'medium';
const STORAGE_KEY = 'scratch_builder.graphics.v1';

export function isQualityLevel(value: unknown): value is QualityLevel {
  return typeof value === 'string' && Object.hasOwn(QUALITY, value);
}

/**
 * The player's graphics quality. It belongs to the device rather than to an
 * island, so it's stored apart from saves.
 */
export class GraphicsSettings {
  private current: QualityLevel;
  private listeners = new Set<(settings: QualitySettings) => void>();

  /** `override` (from the URL) wins over the stored choice, and isn't stored. */
  constructor(override?: string | null) {
    this.current = isQualityLevel(override) ? override : readStored();
  }

  get level(): QualityLevel {
    return this.current;
  }

  get settings(): QualitySettings {
    return QUALITY[this.current];
  }

  set(level: QualityLevel): void {
    if (level === this.current) return;
    this.current = level;
    try {
      localStorage.setItem(STORAGE_KEY, level);
    } catch {
      // Private browsing: the choice just lasts for this session.
    }
    for (const fn of this.listeners) fn(this.settings);
  }

  /** Calls `fn` now and after every change. Returns a function that stops it. */
  apply(fn: (settings: QualitySettings) => void): () => void {
    this.listeners.add(fn);
    fn(this.settings);
    return () => this.listeners.delete(fn);
  }
}

function readStored(): QualityLevel {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return isQualityLevel(stored) ? stored : DEFAULT_LEVEL;
  } catch {
    return DEFAULT_LEVEL;
  }
}
