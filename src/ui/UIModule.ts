import type { GameContext, GameModule } from '../core/Module';
import { keyLabel } from '../core/Input';
import { formatClock } from '../core/math';
import {
  Tokens,
  type BuildingService,
  type InteractionService,
  type InventoryService,
  type NeedsService,
  type ProgressionService,
  type TimeService,
  type UIPanel,
  type UIService,
} from '../services';
import { BuildPanel } from './BuildPanel';
import { CharacterPanel } from './CharacterPanel';
import { h, icon, sleep } from './dom';
import { effectText, InventoryPanel } from './InventoryPanel';
import { CreditsPanel } from './CreditsPanel';
import { FpsCounter } from './FpsCounter';
import { PauseMenu } from './PauseMenu';

interface Bar {
  fill: HTMLElement;
  value: HTMLElement;
}

/** HTML overlay: HUD, prompts, toasts, milestone banner and panels. */
export class UIModule implements GameModule, UIService {
  readonly id = 'ui';
  readonly runWhilePaused = true;
  openPanelId: string | null = null;

  private ctx!: GameContext;
  private root!: HTMLElement;
  private panels = new Map<string, UIPanel>();
  private panelLayer!: HTMLElement;
  private toasts!: HTMLElement;
  private bannerEl!: HTMLElement;
  private fader!: HTMLElement;
  private bars: Record<'health' | 'hunger' | 'thirst' | 'stamina', Bar> = {} as never;
  private clockEl!: HTMLElement;
  private tideEl!: HTMLElement;
  private tideFill!: HTMLElement;
  private objective!: HTMLElement;
  private prompt!: HTMLElement;
  private progress!: HTMLElement;
  private progressFill!: HTMLElement;
  private progressLabel!: HTMLElement;
  private savedEl!: HTMLElement;
  private refreshTimer = 0;
  private bannerTimer = 0;

  private time!: TimeService;
  private needs!: NeedsService;
  private interaction!: InteractionService;
  private inventory!: InventoryService;
  private building!: BuildingService;
  private progression!: ProgressionService;

  private readonly fps = new FpsCounter();

  init(ctx: GameContext): void {
    this.ctx = ctx;
    this.root = h('div', { class: 'hud' });
    ctx.uiRoot.append(this.root);
    ctx.services.provide(Tokens.ui, this);
    this.buildHud();
  }

  private buildHud() {
    const bar = (key: keyof typeof this.bars, glyph: string, cls: string) => {
      const fill = h('div', { class: `bar-fill ${cls}` });
      const value = h('span', { class: 'bar-value' });
      this.bars[key] = { fill, value };
      return h('div', { class: 'bar-row', title: key }, icon(glyph, undefined, 'icon small'), h('div', { class: 'bar' }, fill), value);
    };
    this.objective = h('div', { class: 'objective' });
    this.clockEl = h('div', { class: 'clock-main' });
    this.tideFill = h('div', { class: 'tide-fill' });
    this.tideEl = h('div', { class: 'tide-label' });
    this.prompt = h('div', { class: 'prompt' });
    this.progressFill = h('div', { class: 'progress-fill' });
    this.progressLabel = h('div', { class: 'progress-label' });
    this.progress = h('div', { class: 'progress' }, this.progressLabel, h('div', { class: 'progress-bar' }, this.progressFill));
    this.toasts = h('div', { class: 'toasts' });
    this.bannerEl = h('div', { class: 'banner' });
    this.fader = h('div', { class: 'fader' });
    this.panelLayer = h('div', { class: 'panel-layer' });
    this.savedEl = h('div', { class: 'saved' }, 'Saved');

    this.root.append(
      h('div', { class: 'hud-top-left' }, this.objective),
      h('div', { class: 'hud-top-right' }, h('div', { class: 'clock' }, this.clockEl, h('div', { class: 'tide' }, this.tideEl, h('div', { class: 'tide-bar' }, this.tideFill))), this.fps.element),
      h(
        'div',
        { class: 'hud-bottom-left' },
        bar('health', '❤️', 'health'),
        bar('hunger', '🍖', 'hunger'),
        bar('thirst', '💧', 'thirst'),
        bar('stamina', '⚡', 'stamina'),
      ),
      h('div', { class: 'hud-bottom-center' }, this.progress, this.prompt),
      h(
        'div',
        { class: 'hud-bottom-right keys' },
        ...(
          [
            ['inventory', 'Bag'],
            ['build', 'Build'],
            ['eat', 'Eat'],
            ['cancel', 'Menu'],
          ] as const
        ).map(([a, label]) => h('div', null, h('kbd', null, keyLabel(a)), ' ', label)),
      ),
      this.toasts,
      this.bannerEl,
      this.savedEl,
      this.panelLayer,
      this.fader,
    );
  }

  start(ctx: GameContext): void {
    this.time = ctx.services.get(Tokens.time);
    this.needs = ctx.services.get(Tokens.needs);
    this.interaction = ctx.services.get(Tokens.interaction);
    this.inventory = ctx.services.get(Tokens.inventory);
    this.building = ctx.services.get(Tokens.building);
    this.progression = ctx.services.get(Tokens.progression);
    const crafting = ctx.services.get(Tokens.crafting);
    const game = ctx.services.get(Tokens.game);

    const close = () => this.openPanel(null);
    this.registerPanel(new InventoryPanel(ctx.content, this.inventory, crafting, this.progression, close));
    this.registerPanel(new BuildPanel(ctx.content, this.inventory, this.building, this.progression, close));
    this.registerPanel(new PauseMenu(game, ctx.graphics, this.fps, ctx.services.get(Tokens.audio), close, () => this.openPanel('credits'), () => this.openPanel('character')));
    this.registerPanel(new CharacterPanel(game, ctx.services.get(Tokens.player), () => this.openPanel('pause')));
    const credits = ctx.services.tryGet(Tokens.assets)?.credits() ?? [];
    this.registerPanel(new CreditsPanel(game, credits, () => this.openPanel('pause')));

    const items = ctx.content.items;
    ctx.events.on('item:gained', (e) => {
      const d = items.get(e.item);
      this.toast(`+${e.count} ${d.name}`, 'info', d.icon, d.iconFilter);
    });
    ctx.events.on('item:crafted', (e) => {
      const d = items.get(e.item);
      this.toast(`Crafted ${d.name}`, 'good', d.icon, d.iconFilter);
    });
    ctx.events.on('item:consumed', (e) => {
      const d = items.get(e.item);
      this.toast(`${d.food?.thirst && (d.food.thirst ?? 0) > (d.food.hunger ?? 0) ? 'Drank' : 'Ate'} ${d.name} (${effectText(d.food ?? {})})`, 'info', d.icon, d.iconFilter);
    });
    ctx.events.on('node:action', (e) => {
      if (e.action === 'drink') this.toast('You drink the cool fresh water. (+60 water)', 'good', '💧');
    });
    ctx.events.on('game:saved', () => {
      this.savedEl.classList.remove('show');
      void this.savedEl.offsetWidth;
      this.savedEl.classList.add('show');
    });
    const refresh = () => this.refreshPanel();
    ctx.events.on('inventory:changed', refresh);
    ctx.events.on('progression:milestone', refresh);

    if (!ctx.state.loadedFromSave) {
      setTimeout(() => this.banner('Washed Ashore', 'You wake on a quiet beach with a few stones, sticks and some plant fiber.', 'Day 1'), 600);
    }
  }

  // ------------------------------------------------------------ UIService

  toast(text: string, kind: 'info' | 'good' | 'warn' = 'info', glyph?: string, filter?: string): void {
    const el = h('div', { class: `toast ${kind}` }, glyph ? icon(glyph, filter, 'icon small') : null, h('span', null, text));
    this.toasts.append(el);
    while (this.toasts.children.length > 5) this.toasts.firstElementChild?.remove();
    setTimeout(() => el.classList.add('out'), 3400);
    setTimeout(() => el.remove(), 3900);
  }

  banner(title: string, subtitle?: string, kicker = 'Milestone reached'): void {
    this.bannerEl.replaceChildren(h('div', { class: 'banner-kicker' }, kicker), h('div', { class: 'banner-title' }, title), subtitle ? h('div', { class: 'banner-sub' }, subtitle) : '');
    this.bannerEl.classList.add('show');
    this.bannerTimer = 4.5;
  }

  async fadeThrough(during: () => void, holdMs = 800): Promise<void> {
    this.fader.classList.add('on');
    await sleep(700);
    during();
    await sleep(holdMs);
    this.fader.classList.remove('on');
    await sleep(700);
  }

  registerPanel(panel: UIPanel): void {
    this.panels.set(panel.id, panel);
    panel.element.classList.add('hidden');
    this.panelLayer.append(panel.element);
  }

  openPanel(id: string | null): void {
    if (this.openPanelId === id) return;
    if (this.openPanelId) {
      const old = this.panels.get(this.openPanelId)!;
      old.element.classList.add('hidden');
      old.onClose?.();
    }
    this.openPanelId = id;
    if (id) {
      const p = this.panels.get(id);
      if (!p) return;
      p.element.classList.remove('hidden');
      p.onOpen?.();
    }
    this.ctx.events.emit('ui:panel', { panel: id });
  }

  togglePanel(id: string): void {
    this.openPanel(this.openPanelId === id ? null : id);
  }

  private refreshPanel() {
    const p = this.openPanelId ? this.panels.get(this.openPanelId) : null;
    (p as { refresh?: () => void } | null)?.refresh?.();
  }

  // ------------------------------------------------------------ per frame

  update(dt: number): void {
    this.fps.frame();
    const { input, state } = this.ctx;

    if (input.wasPressed('cancel')) {
      input.consume('cancel');
      if (this.openPanelId) this.openPanel(null);
      else this.openPanel('pause');
    }
    if (state.paused) return;

    if (input.wasPressed('inventory')) this.togglePanel('inventory');
    if (input.wasPressed('build')) {
      if (this.building.selected) {
        this.building.select(null);
        this.openPanel(null);
      } else this.togglePanel('build');
    }
    if (input.wasPressed('eat')) {
      if (!this.inventory.consumeBest()) this.toast('Nothing useful to eat or drink right now.', 'warn');
    }

    this.refreshTimer += dt;
    if (this.refreshTimer > 0.5) {
      this.refreshTimer = 0;
      this.refreshPanel();
    }
    if (this.bannerTimer > 0) {
      this.bannerTimer -= dt;
      if (this.bannerTimer <= 0) this.bannerEl.classList.remove('show');
    }
    this.updateHud();
  }

  private updateHud() {
    const v = this.needs.values;
    for (const k of ['health', 'hunger', 'thirst', 'stamina'] as const) {
      const pct = Math.round(v[k]);
      this.bars[k].fill.style.width = `${pct}%`;
      this.bars[k].fill.classList.toggle('low', pct < 25);
      this.bars[k].value.textContent = String(pct);
    }

    const t = this.time;
    const w = this.ctx.services.tryGet(Tokens.weather);
    const fair = t.isNight() ? '🌙' : t.hours < 7 || t.hours > 18 ? '🌅' : '☀️';
    const sun = w && w.storm > 0.4 ? '⛈️' : w && w.rain > 0.1 ? '🌧️' : w && w.clouds > 0.6 ? '☁️' : fair;
    this.clockEl.textContent = `${sun} Day ${t.day} · ${formatClock(t.hours)}`;
    const amp = this.ctx.config.time.tideAmplitude;
    const tidePct = ((t.tideLevel + amp) / (2 * amp)) * 100;
    this.tideFill.style.width = `${tidePct.toFixed(0)}%`;
    const tideWord = tidePct < 20 ? 'Low tide' : tidePct > 80 ? 'High tide' : t.tideRising ? 'Tide rising' : 'Tide falling';
    this.tideEl.textContent = `🌊 ${tideWord} ${t.tideRising ? '▲' : '▼'}`;

    const obj = this.progression.currentObjective();
    const total = this.ctx.content.milestones.all().length;
    const objKey = obj ? obj.id : 'done';
    if (this.objective.dataset.key !== objKey) {
      this.objective.dataset.key = objKey;
      this.objective.replaceChildren(
        h('div', { class: 'objective-kicker' }, `Goal · ${this.progression.completedCount()}/${total}`),
        h('div', { class: 'objective-title' }, obj ? obj.title : 'Island Homesteader'),
        h('div', { class: 'objective-hint' }, obj ? obj.hint : 'All goals complete. Keep building your homestead!'),
      );
    }

    // Work progress, build status, or interaction prompt.
    const work = this.interaction.work;
    if (work) {
      this.progress.classList.add('show');
      this.progressLabel.textContent = work.label + '…';
      this.progressFill.style.width = `${Math.min(100, (work.elapsed / work.duration) * 100)}%`;
    } else this.progress.classList.remove('show');

    const status = this.building.status;
    if (this.building.selected && status) {
      this.setPrompt(
        `<b>Building: ${status.name}</b> ${status.valid ? '<span class="ok">Click to place</span>' : `<span class="bad">${status.reason ?? ''}</span>`}<br><span class="muted"><kbd>R</kbd> rotate · <kbd>X</kbd> remove piece · <kbd>Esc</kbd> stop</span>`,
      );
      return;
    }
    const target = this.interaction.target;
    if (target && !work) {
      const keys = ['interact', 'interactAlt'] as const;
      const opts = target.options
        .map((o, i) => {
          const k = `<kbd>${keyLabel(keys[i])}</kbd>`;
          const cost = (o.cost ?? []).map((s) => ` ${s.count} ${this.ctx.content.items.get(s.item).icon}`).join('');
          return o.available ? `${k} ${o.label}${cost}` : `<span class="disabled">${k} ${o.label}${cost} <i>(${o.reason})</i></span>`;
        })
        .join('&nbsp;&nbsp; ');
      this.setPrompt(`<b>${target.title}</b><br>${opts}`);
    } else this.setPrompt('');
  }

  private setPrompt(html: string) {
    if (this.prompt.dataset.html === html) return;
    this.prompt.dataset.html = html;
    this.prompt.innerHTML = html;
    this.prompt.classList.toggle('show', html.length > 0);
  }
}
