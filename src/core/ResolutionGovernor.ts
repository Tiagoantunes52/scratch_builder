/** Slower than this on average (about 54 fps) and the resolution drops. */
const SLOW_MS = 18.5;
/** Faster than this and it may rise again. Just above a 60 Hz display's 16.7 ms. */
const FAST_MS = 17.3;
const STEP = 0.1;
const MIN_SCALE = 0.7;
/** Judge this much play time at once, so one hitch doesn't count. */
const WINDOW_MS = 1000;
/** Longer gaps are loading or a hidden tab, not slow drawing. */
const IGNORE_MS = 250;

/**
 * Picks the resolution that keeps the game smooth. It lowers it step by step
 * while frames are slow, and undoes a step that didn't help: then something
 * else is the limit (the CPU, a 30 Hz display), and a blurrier picture would
 * be for nothing.
 */
export class ResolutionGovernor {
  scale = 1;
  private time = 0;
  private frames = 0;
  /** Average before the last step down, until it's clear whether that helped. */
  private before: number | null = null;
  /** Time to wait before the next step up or down. */
  private downWait = 0;
  private upWait = 0;
  private upDelay = 5000;
  private lastWasUp = false;

  /** Feed the time since the previous frame. Returns true when `scale` changed. */
  frame(intervalMs: number): boolean {
    if (intervalMs <= 0 || intervalMs > IGNORE_MS) return false;
    this.time += intervalMs;
    this.frames++;
    this.downWait -= intervalMs;
    this.upWait -= intervalMs;
    if (this.time < WINDOW_MS) return false;
    const average = this.time / this.frames;
    this.time = 0;
    this.frames = 0;

    if (this.before !== null) {
      const helped = average < this.before * 0.97;
      this.before = null;
      if (!helped) {
        this.downWait = 60_000;
        return this.move(STEP);
      }
    }
    if (average > SLOW_MS) {
      // The last step up was too much: wait longer before trying it again.
      if (this.lastWasUp) this.upDelay = Math.min(this.upDelay * 2, 120_000);
      if (this.downWait > 0 || !this.move(-STEP)) return false;
      this.before = average;
      this.upWait = this.upDelay;
      return true;
    }
    if (average < FAST_MS && this.upWait <= 0) {
      this.upWait = this.upDelay;
      return this.move(STEP);
    }
    return false;
  }

  reset(): void {
    this.scale = 1;
    this.time = this.frames = 0;
    this.before = null;
    this.downWait = this.upWait = 0;
    this.upDelay = 5000;
    this.lastWasUp = false;
  }

  private move(by: number): boolean {
    const next = Math.round(Math.min(1, Math.max(MIN_SCALE, this.scale + by)) * 100) / 100;
    if (next === this.scale) return false;
    this.scale = next;
    this.lastWasUp = by > 0;
    return true;
  }
}
