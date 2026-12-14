import type { GameControls } from '../core/Game';
import { CLOTH_COLORS, HAIR_COLORS, hairStylesFor, SKIN_TONES, withBody, type CharacterLook } from '../modules/player/look';
import type { PlayerService, UIPanel } from '../services';
import { clear, h } from './dom';

/**
 * Change how the character looks: body, skin, hair and clothes. Opened from
 * the pause menu; the camera turns to face the character while it's open.
 */
export class CharacterPanel implements UIPanel {
  readonly id = 'character';
  readonly element: HTMLElement;
  private body: HTMLElement;

  constructor(
    private game: GameControls,
    private player: PlayerService,
    back: () => void,
  ) {
    this.body = h('div', { class: 'panel-body' });
    this.element = h(
      'div',
      { class: 'panel panel-character' },
      h('div', { class: 'panel-head' }, h('h2', null, 'Character'), h('button', { class: 'btn', onclick: back }, 'Done')),
      this.body,
    );
  }

  onOpen(): void {
    this.game.setPaused(true);
    this.player.portrait(true);
    this.render();
  }

  onClose(): void {
    this.player.portrait(false);
    this.game.setPaused(false);
  }

  private set(change: Partial<CharacterLook>) {
    const look = { ...this.player.look, ...change };
    this.player.setLook(change.body ? withBody(look, change.body) : look);
    this.render();
  }

  private render() {
    const look = this.player.look;
    clear(this.body);
    const choice = (label: string, active: boolean, onclick: () => void) => h('button', { class: `btn choice${active ? ' active' : ''}`, onclick }, label);
    const swatches = (colors: Array<{ name: string; css: string }>, current: number, key: 'skin' | 'hairColor' | 'shirt' | 'shorts') =>
      h(
        'div',
        { class: 'swatches' },
        ...colors.map((c, i) =>
          h('button', { class: `swatch${i === current ? ' active' : ''}`, title: c.name, 'aria-label': c.name, style: { background: c.css }, onclick: () => this.set({ [key]: i }) }),
        ),
      );
    const skinCss = SKIN_TONES.map((t) => {
      // The swatch shows the tone on the texture's own light tan, as lit in the game.
      const base = [205, 150, 118];
      const [r, g, b] = t.rgb.map((k, i) => Math.round(Math.min(255, 255 * Math.pow(Math.pow(base[i] / 255, 2.2) * k, 1 / 2.2))));
      return { name: t.name, css: `rgb(${r}, ${g}, ${b})` };
    });

    if (!this.player.hasCharacterArt) {
      this.body.append(h('p', { class: 'muted' }, "The character art isn't loaded in this build, so changes won't show until it is (run npm run assets)."));
    }
    this.body.append(
      h('h3', null, 'Body'),
      h('div', { class: 'choices' }, choice('Male', look.body === 'male', () => this.set({ body: 'male' })), choice('Female', look.body === 'female', () => this.set({ body: 'female' }))),
      h('h3', null, 'Skin'),
      swatches(skinCss, look.skin, 'skin'),
      h('h3', null, 'Hair'),
      h(
        'div',
        { class: 'choices' },
        ...hairStylesFor(look.body).map((s) => choice(s.name, look.hair === s.id, () => this.set({ hair: s.id }))),
        look.body === 'male' ? choice(look.beard ? 'Beard ✓' : 'Beard', look.beard, () => this.set({ beard: !look.beard })) : null,
      ),
      swatches(HAIR_COLORS.map((c) => ({ name: c.name, css: c.hex })), look.hairColor, 'hairColor'),
      h('h3', null, 'Shirt'),
      swatches(CLOTH_COLORS.map((c) => ({ name: c.name, css: c.hex })), look.shirt, 'shirt'),
      h('h3', null, 'Shorts'),
      swatches(CLOTH_COLORS.map((c) => ({ name: c.name, css: c.hex })), look.shorts, 'shorts'),
    );
  }
}
