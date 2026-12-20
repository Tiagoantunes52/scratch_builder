import type { Content } from '../content/Content';
import type { CraftingService, InventoryService, ProgressionService, UIPanel } from '../services';
import { clear, h, icon } from './dom';

/** Bag (left) and crafting list (right). */
export class InventoryPanel implements UIPanel {
  readonly id = 'inventory';
  readonly element: HTMLElement;
  private bag: HTMLElement;
  private recipes: HTMLElement;

  constructor(
    private content: Content,
    private inventory: InventoryService,
    private crafting: CraftingService,
    private progression: ProgressionService,
    private requestClose: () => void,
  ) {
    this.bag = h('div', { class: 'bag-grid' });
    this.recipes = h('div', { class: 'recipe-list' });
    this.element = h(
      'div',
      { class: 'panel panel-inventory' },
      h('div', { class: 'panel-head' }, h('h2', null, 'Bag & Crafting'), h('button', { class: 'close', onclick: () => this.requestClose() }, '✕')),
      h(
        'div',
        { class: 'panel-body two-col' },
        h('section', null, h('h3', null, 'Bag'), this.bag, h('p', { class: 'muted small' }, 'Click food to eat it. F eats the best food you have.')),
        h('section', null, h('h3', null, 'Crafting'), this.recipes),
      ),
    );
  }

  onOpen(): void {
    this.refresh();
  }

  refresh(): void {
    clear(this.bag);
    for (const slot of this.inventory.inventory.slots) {
      if (!slot) {
        this.bag.append(h('div', { class: 'slot empty' }));
        continue;
      }
      const def = this.content.items.get(slot.item);
      const food = def.food;
      const tip = `${def.name}: ${def.description}${food ? ` (${effectText(food)})` : ''}`;
      this.bag.append(
        h(
          'div',
          {
            class: `slot ${food ? 'edible' : ''}`,
            title: tip,
            onclick: food ? () => this.inventory.consume(slot.item) : undefined,
          },
          icon(def.icon, def.iconFilter),
          h('span', { class: 'count' }, slot.count > 1 ? slot.count : ''),
          h('span', { class: 'slot-name' }, def.name),
        ),
      );
    }

    clear(this.recipes);
    for (const r of this.content.recipes.all()) {
      const out = this.content.items.get(r.output.item);
      const check = this.crafting.check(r.id);
      if (check.locked) {
        const m = r.requires ? this.content.milestones.tryGet(r.requires) : undefined;
        this.recipes.append(h('div', { class: 'recipe locked' }, icon('🔒'), h('div', { class: 'recipe-main' }, h('strong', null, '???'), h('div', { class: 'muted small' }, `Unlocks with "${m?.title ?? r.requires}"`))));
        continue;
      }
      const inputs = h(
        'div',
        { class: 'inputs' },
        ...r.inputs.map((s) => {
          const d = this.content.items.get(s.item);
          const have = this.inventory.count(s.item);
          return h('span', { class: `input ${have >= s.count ? 'ok' : 'missing'}`, title: d.name }, icon(d.icon, d.iconFilter, 'icon small'), `${have}/${s.count}`);
        }),
      );
      const note = check.needsStation ? `Needs a burning ${check.needsStation} nearby` : check.noRoom ? 'Bag is full' : '';
      this.recipes.append(
        h(
          'div',
          { class: `recipe ${check.ok ? 'ready' : ''}` },
          icon(out.icon, out.iconFilter),
          h('div', { class: 'recipe-main' }, h('strong', null, out.name + (r.output.count > 1 ? ` ×${r.output.count}` : '')), inputs, note ? h('div', { class: 'muted small' }, note) : null),
          h('button', { class: 'btn', disabled: check.ok ? undefined : 'true', onclick: () => this.crafting.craft(r.id) }, 'Craft'),
        ),
      );
    }
    void this.progression;
  }
}

export function effectText(e: { hunger?: number; thirst?: number; health?: number }): string {
  const parts: string[] = [];
  if (e.hunger) parts.push(`${e.hunger > 0 ? '+' : ''}${e.hunger} food`);
  if (e.thirst) parts.push(`${e.thirst > 0 ? '+' : ''}${e.thirst} water`);
  if (e.health) parts.push(`${e.health > 0 ? '+' : ''}${e.health} health`);
  return parts.join(', ');
}
