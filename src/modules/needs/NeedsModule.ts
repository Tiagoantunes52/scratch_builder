import type { NeedEffects } from '../../content/types';
import type { GameContext, GameModule } from '../../core/Module';
import { clamp } from '../../core/math';
import { Tokens, type Needs, type NeedsService, type PlayerService, type TimeService, type UIService } from '../../services';

/**
 * Hunger, thirst, health and stamina. Middle ground between survival and
 * cozy: needs drain slowly, and running dry hurts but never ends the game —
 * the player collapses and wakes up at their shelter the next morning.
 */
export class NeedsModule implements GameModule, NeedsService {
  readonly id = 'needs';
  values: Needs = { health: 100, hunger: 90, thirst: 85, stamina: 100 };
  private ctx!: GameContext;
  private time!: TimeService;
  private player?: PlayerService;
  private ui?: UIService;
  private collapsing = false;
  private sinceStaminaUse = 10;
  private warned = { hunger: false, thirst: false };

  init(ctx: GameContext): void {
    this.ctx = ctx;
    this.time = ctx.services.get(Tokens.time);
    ctx.services.provide(Tokens.needs, this);
  }

  load(data: unknown): void {
    const d = data as Partial<Needs> | undefined;
    if (d) this.set(d);
  }

  start(ctx: GameContext): void {
    this.player = ctx.services.get(Tokens.player);
    this.ui = ctx.services.get(Tokens.ui);
  }

  save(): Needs {
    return { ...this.values };
  }

  apply(e: NeedEffects): void {
    this.set({
      health: this.values.health + (e.health ?? 0),
      hunger: this.values.hunger + (e.hunger ?? 0),
      thirst: this.values.thirst + (e.thirst ?? 0),
      stamina: this.values.stamina + (e.stamina ?? 0),
    });
  }

  set(v: Partial<Needs>): void {
    for (const k of ['health', 'hunger', 'thirst', 'stamina'] as const) {
      const val = v[k];
      if (typeof val === 'number' && Number.isFinite(val)) this.values[k] = clamp(val, 0, 100);
    }
  }

  useStamina(amount: number): boolean {
    this.sinceStaminaUse = 0;
    if (this.values.stamina < amount) return false;
    this.values.stamina -= amount;
    return true;
  }

  update(dt: number): void {
    const cfg = this.ctx.config.needs;
    const hours = (dt / this.ctx.config.time.dayLengthSeconds) * 24;
    const v = this.values;
    v.hunger = Math.max(0, v.hunger - cfg.hungerPerHour * hours);
    v.thirst = Math.max(0, v.thirst - cfg.thirstPerHour * hours);

    const starving = v.hunger <= 0 || v.thirst <= 0;
    if (starving) v.health = Math.max(0, v.health - cfg.starvingDamagePerHour * hours);
    else if (v.hunger > 50 && v.thirst > 50) v.health = Math.min(100, v.health + cfg.healthRegenPerHour * hours);

    // Stamina comes back shortly after the player stops sprinting.
    this.sinceStaminaUse += dt;
    if (this.sinceStaminaUse > 0.8) v.stamina = Math.min(100, v.stamina + cfg.staminaRegenPerSecond * dt);

    this.warn('thirst', v.thirst, 'You are getting thirsty. Coconuts or the spring will help.');
    this.warn('hunger', v.hunger, 'You are getting hungry. Try shellfish at low tide.');

    if (v.health <= 0 && !this.collapsing) this.collapse();
  }

  private warn(kind: 'hunger' | 'thirst', value: number, text: string) {
    if (value < 20 && !this.warned[kind]) {
      this.warned[kind] = true;
      this.ui?.toast(text, 'warn');
    } else if (value > 35) this.warned[kind] = false;
  }

  private collapse() {
    this.collapsing = true;
    this.ctx.events.emit('player:collapsed', {});
    const ui = this.ui;
    const run = () => {
      const p = this.player!;
      p.teleport(p.respawnPoint.x, p.respawnPoint.z);
      this.time.advanceTo(this.ctx.config.time.wakeHour);
      this.set({ ...this.ctx.config.needs.collapseRestore, stamina: 100 });
      this.collapsing = false;
    };
    if (ui) {
      ui.toast('You collapsed from exhaustion…', 'warn');
      void ui.fadeThrough(run, 1400).then(() => ui.toast('You wake up, weak but alive.', 'info'));
    } else run();
  }
}
