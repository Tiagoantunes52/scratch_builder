import type { BuildableDef, ItemDef, ItemStack, MilestoneDef, NodeDef, RecipeDef, ToolType } from './types';

export class Registry<T extends { id: string }> {
  private map = new Map<string, T>();
  constructor(readonly kind: string) {}

  add(def: T): void {
    if (this.map.has(def.id)) throw new Error(`Duplicate ${this.kind} id "${def.id}"`);
    this.map.set(def.id, def);
  }

  addAll(defs: T[]): void {
    defs.forEach((d) => this.add(d));
  }

  get(id: string): T {
    const def = this.map.get(id);
    if (!def) throw new Error(`Unknown ${this.kind} "${id}"`);
    return def;
  }

  tryGet(id: string): T | undefined {
    return this.map.get(id);
  }

  has(id: string): boolean {
    return this.map.has(id);
  }

  all(): T[] {
    return [...this.map.values()];
  }
}

/** All game content. Content packs register into this at startup. */
export class Content {
  readonly items = new Registry<ItemDef>('item');
  readonly recipes = new Registry<RecipeDef>('recipe');
  readonly nodes = new Registry<NodeDef>('node');
  readonly buildables = new Registry<BuildableDef>('buildable');
  readonly milestones = new Registry<MilestoneDef>('milestone');
  startingItems: ItemStack[] = [];

  /** Cheapest item that satisfies a tool requirement, for "needs X" hints. */
  toolName(type: ToolType, tier: number): string {
    const match = this.items
      .all()
      .filter((i) => i.tool && i.tool.type === type && i.tool.tier >= tier)
      .sort((a, b) => a.tool!.tier - b.tool!.tier)[0];
    return match?.name ?? `${type} (tier ${tier})`;
  }

  /** Returns a list of problems (unknown ids etc.). Empty = valid. */
  validate(): string[] {
    const errors: string[] = [];
    const checkStack = (where: string, s: ItemStack) => {
      if (!this.items.has(s.item)) errors.push(`${where}: unknown item "${s.item}"`);
      if (!(s.count > 0)) errors.push(`${where}: count must be > 0`);
    };
    const checkMilestone = (where: string, id?: string) => {
      if (id && !this.milestones.has(id)) errors.push(`${where}: unknown milestone "${id}"`);
    };

    for (const item of this.items.all()) {
      if (item.maxStack < 1) errors.push(`item ${item.id}: maxStack must be >= 1`);
      if (item.category === 'tool' && !item.tool) errors.push(`item ${item.id}: tool category without tool data`);
    }
    for (const r of this.recipes.all()) {
      checkStack(`recipe ${r.id} output`, r.output);
      r.inputs.forEach((s) => checkStack(`recipe ${r.id} input`, s));
      checkMilestone(`recipe ${r.id}`, r.requires);
    }
    for (const n of this.nodes.all()) {
      if (n.actions.length === 0) errors.push(`node ${n.id}: needs at least one action`);
      if (n.actions.length > 2) errors.push(`node ${n.id}: at most two actions (E / Q)`);
      for (const a of n.actions) {
        a.yields?.forEach((y) => {
          if (!this.items.has(y.item)) errors.push(`node ${n.id}.${a.id}: unknown item "${y.item}"`);
        });
        if (a.tool && !this.items.all().some((i) => i.tool?.type === a.tool!.type && i.tool.tier >= a.tool!.tier)) {
          errors.push(`node ${n.id}.${a.id}: no item provides tool ${a.tool.type} tier ${a.tool.tier}`);
        }
      }
    }
    for (const b of this.buildables.all()) {
      b.cost.forEach((s) => checkStack(`buildable ${b.id} cost`, s));
      b.repair?.forEach((s) => checkStack(`buildable ${b.id} repair`, s));
      b.relight?.forEach((s) => checkStack(`buildable ${b.id} relight`, s));
      if (b.rainwater && !(b.rainwater.capacity >= 1 && b.rainwater.perHour > 0)) errors.push(`buildable ${b.id}: rainwater must hold at least one drink and fill up`);
      checkMilestone(`buildable ${b.id}`, b.requires);
    }
    this.startingItems.forEach((s) => checkStack('starting items', s));
    return errors;
  }
}
