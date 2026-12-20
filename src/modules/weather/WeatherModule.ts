import type { GameContext, GameModule } from '../../core/Module';
import { Tokens, type BuildingService, type TimeService, type WeatherService, type WorldService } from '../../services';
import { wetness } from '../../world/groundLight';
import { sharedUniforms } from '../../world/materials';
import { Rain } from '../../world/Rain';
import { seaState } from '../../world/waves';
import { forecast, type Forecast } from './forecast';

/** Seconds of steady rain until everything is soaked, and until it's dry again. */
const SOAK_SECONDS = 25;
const DRY_SECONDS = 90;
const SPEED_OF_SOUND = 340;

/** Rain, wind and storms. Everything else reads the weather from here. */
export class WeatherModule implements GameModule, WeatherService {
  readonly id = 'weather';
  clouds = 0;
  rain = 0;
  storm = 0;
  wetness = 0;
  flash = 0;

  private ctx!: GameContext;
  private time!: TimeService;
  private world!: WorldService;
  private building?: BuildingService;
  private drops!: Rain;
  private nextStrike = 0;
  private strikeAge = Infinity;
  private strikePower = 0;
  private thunder: Array<{ in: number; distance: number }> = [];

  /** `fixed` keeps one kind of weather, for testing and benchmarks. */
  constructor(private readonly fixed?: Forecast) {}

  init(ctx: GameContext): void {
    this.ctx = ctx;
    this.time = ctx.services.get(Tokens.time);
    ctx.services.provide(Tokens.weather, this);
  }

  start(ctx: GameContext): void {
    this.world = ctx.services.get(Tokens.world);
    this.building = ctx.services.tryGet(Tokens.building);
    this.drops = new Rain(this.world.heightfield);
    ctx.scene.add(this.drops.group);
    Object.assign(this, this.at(this.time.totalHours));
    this.wetness = this.rain > 0.1 ? 1 : 0;
    this.apply();
  }

  private at(totalHours: number): Forecast {
    return this.fixed ?? forecast(this.ctx.state.seed, totalHours);
  }

  rainAt(totalHours: number): number {
    return this.at(totalHours).rain;
  }

  stormAt(totalHours: number): number {
    return this.at(totalHours).storm;
  }

  update(dt: number): void {
    const { clouds, rain, storm } = this.at(this.time.totalHours);
    this.clouds = clouds;
    this.rain = rain;
    this.storm = storm;
    this.wetness = Math.min(1, Math.max(0, this.wetness + (rain > 0.05 ? (dt / SOAK_SECONDS) * Math.min(1, rain * 2) : -dt / DRY_SECONDS)));
    this.updateLightning(dt);
    this.apply();
  }

  private apply(): void {
    wetness.value = this.wetness;
    sharedUniforms.uGale.value = 1 + 0.5 * this.rain + 1.3 * this.storm;
    // The waves' steepness adds up to 0.29; it has to stay well under 1.
    seaState.scale = 1 + 0.3 * this.rain + 0.9 * this.storm;
  }

  /** A flash now and then, and its thunder once the sound has travelled here. */
  private updateLightning(dt: number): void {
    this.strikeAge += dt;
    this.nextStrike -= dt;
    if (this.storm > 0.4 && this.nextStrike <= 0) {
      this.nextStrike = 10 + Math.random() * 25;
      const distance = 250 + Math.random() ** 1.5 * 3200;
      this.strikeAge = 0;
      this.strikePower = 1 / (1 + distance / 900);
      this.thunder.push({ in: distance / SPEED_OF_SOUND, distance });
    }
    // One soft swell of light per strike rather than a strobe, which can trigger seizures.
    const a = this.strikeAge;
    this.flash = a < 1 ? this.strikePower * Math.min(1, a / 0.06) * Math.exp(-a * 5) : 0;
    this.thunder = this.thunder.filter((t) => {
      t.in -= dt;
      if (t.in > 0) return true;
      this.ctx.events.emit('weather:thunder', { distance: t.distance });
      return false;
    });
  }

  lateUpdate(): void {
    this.drops.update(this.ctx.camera, this.rain, this.storm, this.world.waterLevel(), this.building?.roofs() ?? []);
  }
}
