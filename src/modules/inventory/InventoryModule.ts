import type { ItemStack, ToolType } from '../../content/types';
import type { GameContext, GameModule } from '../../core/Module';
import { Tokens, type InventoryService, type NeedsService } from '../../services';
import { Inventory, type Slot } from './Inventory';

const SLOTS = 24;

export class InventoryModule implements GameModule, InventoryService {
  readonly id = 'inventory';
  inventory!: Inventory;
  private ctx!: GameContext;
  private needs?: NeedsService;
  private loaded = false;

  init(ctx: GameContext): void {
    this.ctx = ctx;
    this.inventory = new Inventory(SLOTS, (item) => ctx.content.items.tryGet(item)?.maxStack ?? 1);
    this.inventory.onChange(() => ctx.events.emit('inventory:changed', {}));
    ctx.services.provide(Tokens.inventory, this);
  }

  load(data: unknown): void {
    if (Array.isArray(data)) {
      this.inventory.deserialize(data as Array<Slot | null>, (id) => this.ctx.content.items.has(id));
      this.loaded = true;
    }
  }

  start(ctx: GameContext): void {
    this.needs = ctx.services.get(Tokens.needs);
    if (!this.loaded) ctx.content.startingItems.forEach((s) => this.inventory.add(s.item, s.count));
  }

  save(): unknown {
    return this.inventory.serialize();
  }

  give(item: string, count: number): number {
    const left = this.inventory.add(item, count);
    const added = count - left;
    if (added > 0) this.ctx.events.emit('item:gained', { item, count: added });
    return left;
  }

  take(item: string, count: number): boolean {
    return this.inventory.remove(item, count);
  }

  count(item: string): number {
    return this.inventory.count(item);
  }

  hasAll(stacks: ItemStack[]): boolean {
    return this.inventory.has(stacks);
  }

  takeAll(stacks: ItemStack[]): boolean {
    return this.inventory.removeAll(stacks);
  }

  canFit(item: string, count: number): boolean {
    return this.inventory.canFit(item, count);
  }

  bestTool(type: ToolType): { item: string; tier: number } | null {
    let best: { item: string; tier: number } | null = null;
    for (const s of this.inventory.slots) {
      if (!s) continue;
      const tool = this.ctx.content.items.tryGet(s.item)?.tool;
      if (tool?.type === type && (!best || tool.tier > best.tier)) best = { item: s.item, tier: tool.tier };
    }
    return best;
  }

  consume(item: string): boolean {
    const def = this.ctx.content.items.tryGet(item);
    if (!def?.food || !this.inventory.remove(item, 1)) return false;
    this.needs?.apply(def.food);
    this.ctx.events.emit('item:consumed', { item });
    return true;
  }

  consumeBest(): string | null {
    const needs = this.needs?.values;
    if (!needs) return null;
    const hungerGap = 100 - needs.hunger;
    const thirstGap = 100 - needs.thirst;
    let best: { item: string; score: number } | null = null;
    for (const s of this.inventory.slots) {
      if (!s) continue;
      const food = this.ctx.content.items.tryGet(s.item)?.food;
      if (!food) continue;
      // Value = how much of the current gaps it fills, minus side effects.
      const score =
        Math.min(food.hunger ?? 0, hungerGap) + Math.min(food.thirst ?? 0, thirstGap) + Math.min(0, food.health ?? 0) + Math.min(0, food.thirst ?? 0);
      if (score > 0 && (!best || score > best.score)) best = { item: s.item, score };
    }
    if (best && this.consume(best.item)) return best.item;
    return null;
  }
}
