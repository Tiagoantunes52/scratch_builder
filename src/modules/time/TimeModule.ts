import type { GameContext, GameModule } from '../../core/Module';
import { smoothstep } from '../../core/math';
import { Tokens, type TimeService } from '../../services';

const TIDE_PHASE = -Math.PI / 2;

interface TimeSave {
  totalHours: number;
}

/** Game clock: day/night and tides. Everything time-based reads from here. */
export class TimeModule implements GameModule, TimeService {
  readonly id = 'time';
  totalHours = 0;
  private ctx!: GameContext;
  private lastHour = -1;
  private lastDay = -1;

  init(ctx: GameContext): void {
    this.ctx = ctx;
    this.totalHours = ctx.config.time.startHour;
    ctx.services.provide(Tokens.time, this);
  }

  load(data: unknown): void {
    const d = data as TimeSave | undefined;
    if (d && typeof d.totalHours === 'number') this.totalHours = d.totalHours;
  }

  start(): void {
    this.lastHour = Math.floor(this.hours);
    this.lastDay = this.day;
  }

  save(): TimeSave {
    return { totalHours: this.totalHours };
  }

  get hours(): number {
    return this.totalHours % 24;
  }

  get day(): number {
    return Math.floor(this.totalHours / 24) + 1;
  }

  get tideLevel(): number {
    const { tidePeriodHours, tideAmplitude } = this.ctx.config.time;
    // Phase chosen so day 1 starts near high tide, with low tide around midday.
    return tideAmplitude * Math.sin((this.totalHours / tidePeriodHours) * Math.PI * 2 + TIDE_PHASE);
  }

  get tideRising(): boolean {
    const { tidePeriodHours } = this.ctx.config.time;
    return Math.cos((this.totalHours / tidePeriodHours) * Math.PI * 2 + TIDE_PHASE) > 0;
  }

  get daylight(): number {
    const h = this.hours;
    return smoothstep(5.2, 7, h) * (1 - smoothstep(18, 19.6, h));
  }

  isNight(): boolean {
    const h = this.hours;
    return h >= 19.5 || h < 5.2;
  }

  advanceTo(hour: number): void {
    const now = this.hours;
    let delta = hour - now;
    if (delta <= 0) delta += 24;
    this.totalHours += delta;
    this.emitClockEvents();
  }

  update(dt: number): void {
    this.totalHours += (dt / this.ctx.config.time.dayLengthSeconds) * 24;
    this.emitClockEvents();
  }

  private emitClockEvents() {
    const hour = Math.floor(this.hours);
    if (hour !== this.lastHour) {
      this.lastHour = hour;
      this.ctx.events.emit('time:hour', { day: this.day, hour });
    }
    if (this.day !== this.lastDay) {
      this.lastDay = this.day;
      this.ctx.events.emit('time:newDay', { day: this.day });
    }
  }
}
