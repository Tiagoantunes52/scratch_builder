import type { Content } from '../content/Content';
import type { BuildingService, InventoryService, ProgressionService, UIPanel } from '../services';
import { clear, h, icon } from './dom';

export class BuildPanel implements UIPanel {
  readonly id = 'build';
  readonly element: HTMLElement;
  private list: HTMLElement;

  constructor(
    private content: Content,
    private inventory: InventoryService,
    private building: BuildingService,
    private progression: ProgressionService,
    private requestClose: () => void,
  ) {
    this.list = h('div', { class: 'build-grid' });
    this.element = h(
      'div',
      { class: 'panel panel-build' },
      h('div', { class: 'panel-head' }, h('h2', null, 'Build'), h('button', { class: 'close', onclick: () => this.requestClose() }, '✕')),
      h('div', { class: 'panel-body' }, this.list, h('p', { class: 'muted small' }, 'Pick a piece, then click in the world to place it. R rotates, X removes a piece (half the materials back), Esc stops building.')),
    );
  }

  onOpen(): void {
    this.refresh();
  }

  refresh(): void {
    clear(this.list);
    for (const b of this.content.buildables.all()) {
      const unlocked = this.progression.isUnlocked(b.requires);
      const affordable = this.inventory.hasAll(b.cost);
      if (!unlocked) {
        const m = b.requires ? this.content.milestones.tryGet(b.requires) : undefined;
        this.list.append(h('div', { class: 'build-card locked' }, icon('🔒', undefined, 'icon big'), h('strong', null, b.name), h('div', { class: 'muted small' }, `Unlocks with "${m?.title ?? b.requires}"`)));
        continue;
      }
      const cost = h(
        'div',
        { class: 'inputs' },
        ...b.cost.map((s) => {
          const d = this.content.items.get(s.item);
          const have = this.inventory.count(s.item);
          return h('span', { class: `input ${have >= s.count ? 'ok' : 'missing'}`, title: d.name }, icon(d.icon, d.iconFilter, 'icon small'), `${have}/${s.count}`);
        }),
      );
      this.list.append(
        h(
          'button',
          {
            class: `build-card ${affordable ? 'ready' : ''} ${this.building.selected === b.id ? 'selected' : ''}`,
            title: b.description,
            onclick: () => {
              this.building.select(b.id);
              this.requestClose();
            },
          },
          icon(b.icon, undefined, 'icon big'),
          h('strong', null, b.name),
          h('div', { class: 'muted small' }, b.description),
          cost,
        ),
      );
    }
  }
}
