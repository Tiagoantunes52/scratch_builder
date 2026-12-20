import type { AssetCredit } from '../assets/AssetLibrary';
import type { GameControls } from '../core/Game';
import type { UIPanel } from '../services';
import { h } from './dom';

/** Code the game is built on (open-source licences). */
const LIBRARIES: Array<{ name: string; url: string; licence: string }> = [
  { name: 'three.js', url: 'https://threejs.org', licence: 'MIT' },
  { name: 'Rapier physics', url: 'https://rapier.rs', licence: 'Apache 2.0' },
  { name: 'simplex-noise', url: 'https://github.com/jwagner/simplex-noise.js', licence: 'MIT' },
];

const link = (text: string, url?: string) => (url ? h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, text) : text);

/**
 * Credits for the art in use (from the asset manifest) and the libraries the
 * game is built on. Opened from the pause menu.
 */
export class CreditsPanel implements UIPanel {
  readonly id = 'credits';
  readonly element: HTMLElement;

  constructor(
    private game: GameControls,
    credits: AssetCredit[],
    back: () => void,
  ) {
    const art = credits.length
      ? h('ul', { class: 'credit-list' }, ...credits.map(creditItem))
      : h('p', { class: 'muted' }, "This build uses only the game's own placeholder art.");
    this.element = h(
      'div',
      { class: 'panel panel-credits' },
      h('div', { class: 'panel-head' }, h('h2', null, 'Credits'), h('button', { class: 'btn', onclick: back }, 'Back')),
      h(
        'div',
        { class: 'panel-body' },
        h('h3', null, 'Art and sound'),
        art,
        h('h3', null, 'Built with'),
        h(
          'ul',
          { class: 'credit-list' },
          ...LIBRARIES.map((l) => h('li', { class: 'credit' }, h('span', { class: 'credit-title' }, link(l.name, l.url)), h('span', { class: 'muted small' }, ` · ${l.licence}`))),
        ),
      ),
    );
  }

  onOpen(): void {
    this.game.setPaused(true);
  }

  onClose(): void {
    this.game.setPaused(false);
  }
}

function creditItem(c: AssetCredit): HTMLElement {
  return h(
    'li',
    { class: 'credit' },
    h('div', { class: 'credit-title' }, c.title, c.author ? h('span', { class: 'muted' }, ` by ${c.author}`) : null),
    h('div', { class: 'muted small' }, `${c.usedFor} · `, link(c.source, c.url), ` · ${c.licence}`),
    c.changes ? h('div', { class: 'muted small' }, `Changes: ${c.changes}`) : null,
  );
}
