import type { MilestoneDef, ProgressStats } from '../../content/types';
import type { GameContext, GameModule } from '../../core/Module';
import { Tokens, type ProgressionService, type UIService } from '../../services';

interface ProgressionSave {
  completed: string[];
  stats: ProgressStats;
}

const emptyStats = (): ProgressStats => ({ gathered: {}, crafted: {}, placed: {}, consumed: {}, actions: {} });

/**
 * Tracks what the player has done and completes milestones. Every completion
 * emits `progression:milestone` — future puzzles or side quests can listen
 * for it without this module knowing they exist.
 */
export class ProgressionModule implements GameModule, ProgressionService {
  readonly id = 'progression';
  stats: ProgressStats = emptyStats();
  private completed = new Set<string>();
  private ctx!: GameContext;
  private ui?: UIService;
  private milestones: MilestoneDef[] = [];

  init(ctx: GameContext): void {
    this.ctx = ctx;
    this.milestones = [...ctx.content.milestones.all()].sort((a, b) => a.order - b.order);
    ctx.services.provide(Tokens.progression, this);

    const bump = (bucket: Record<string, number>, key: string, n = 1) => {
      bucket[key] = (bucket[key] ?? 0) + n;
      this.evaluate();
    };
    ctx.events.on('item:gained', (e) => bump(this.stats.gathered, e.item, e.count));
    ctx.events.on('item:crafted', (e) => bump(this.stats.crafted, e.item, e.count));
    ctx.events.on('item:consumed', (e) => bump(this.stats.consumed, e.item));
    ctx.events.on('building:placed', (e) => bump(this.stats.placed, e.buildable));
    ctx.events.on('building:removed', (e) => {
      this.stats.placed[e.buildable] = Math.max(0, (this.stats.placed[e.buildable] ?? 0) - 1);
    });
    ctx.events.on('node:action', (e) => bump(this.stats.actions, `${e.node}:${e.action}`));
    ctx.events.on('building:action', (e) => bump(this.stats.actions, `${e.buildable}:${e.action}`));
  }

  load(data: unknown): void {
    const d = data as ProgressionSave | undefined;
    if (!d) return;
    this.completed = new Set((d.completed ?? []).filter((id) => this.ctx.content.milestones.has(id)));
    this.stats = { ...emptyStats(), ...d.stats };
  }

  start(ctx: GameContext): void {
    this.ui = ctx.services.get(Tokens.ui);
  }

  save(): ProgressionSave {
    return { completed: [...this.completed], stats: this.stats };
  }

  recordAction(key: string): void {
    this.stats.actions[key] = (this.stats.actions[key] ?? 0) + 1;
    this.evaluate();
  }

  isCompleted(id: string): boolean {
    return this.completed.has(id);
  }

  isUnlocked(requires?: string): boolean {
    return !requires || this.completed.has(requires);
  }

  currentObjective(): MilestoneDef | null {
    return this.milestones.find((m) => !this.completed.has(m.id)) ?? null;
  }

  completedCount(): number {
    return this.completed.size;
  }

  private evaluate() {
    for (const m of this.milestones) {
      if (this.completed.has(m.id) || !m.check(this.stats)) continue;
      this.completed.add(m.id);
      const unlocks = m.unlocks?.length ? `Unlocked: ${m.unlocks.join(', ')}` : undefined;
      this.ui?.banner(m.title, unlocks);
      this.ctx.events.emit('progression:milestone', { id: m.id, title: m.title });
    }
  }
}
