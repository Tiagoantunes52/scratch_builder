import type { GameControls } from '../core/Game';
import { QUALITY_LEVELS, type GraphicsSettings } from '../core/graphics';
import type { AudioService, UIPanel } from '../services';
import { h } from './dom';
import type { FpsCounter } from './FpsCounter';

export const CONTROLS: Array<[string, string]> = [
  ['W A S D', 'Move'],
  ['Shift', 'Sprint'],
  ['Space', 'Jump'],
  ['Drag mouse', 'Turn the camera'],
  ['Mouse wheel', 'Zoom'],
  ['E / Q', 'Interact (main / second action)'],
  ['F', 'Eat or drink the best food'],
  ['I or Tab', 'Bag & crafting'],
  ['B', 'Build menu'],
  ['R / X', 'Rotate / remove (while building)'],
  ['Esc', 'Cancel / menu'],
];

export function controlsTable(): HTMLElement {
  return h('div', { class: 'controls' }, ...CONTROLS.map(([k, v]) => h('div', { class: 'control-row' }, h('kbd', null, k), h('span', null, v))));
}

export class PauseMenu implements UIPanel {
  readonly id = 'pause';
  readonly element: HTMLElement;
  private savedNote: HTMLElement;
  private qualityButtons = h('div', { class: 'choices' });
  private newGameButton: HTMLButtonElement;
  private confirmNewGame = false;

  constructor(
    private game: GameControls,
    private graphics: GraphicsSettings,
    private fps: FpsCounter,
    audio: AudioService,
    private requestClose: () => void,
    openCredits: () => void,
    openCharacter: () => void,
  ) {
    this.savedNote = h('span', { class: 'muted small' }, '');
    // Two-step confirm instead of window.confirm (blocked in some embeds).
    this.newGameButton = h(
      'button',
      {
        class: 'btn danger',
        onclick: () => {
          if (this.confirmNewGame) this.game.newGame();
          else {
            this.confirmNewGame = true;
            this.newGameButton.textContent = 'Click again: this replaces your save';
          }
        },
      },
      'New island',
    );
    this.element = h(
      'div',
      { class: 'panel panel-pause' },
      h('div', { class: 'panel-head' }, h('h2', null, 'Paused')),
      h(
        'div',
        { class: 'panel-body' },
        h(
          'div',
          { class: 'menu-buttons' },
          h('button', { class: 'btn primary', onclick: () => this.requestClose() }, 'Resume'),
          h(
            'button',
            {
              class: 'btn',
              onclick: () => {
                this.game.saveNow();
                this.savedNote.textContent = 'Saved.';
              },
            },
            'Save game',
          ),
          h('button', { class: 'btn', onclick: openCharacter }, 'Character'),
          h('button', { class: 'btn', onclick: openCredits }, 'Credits'),
          this.newGameButton,
          this.savedNote,
        ),
        h('h3', null, 'Graphics'),
        this.qualityButtons,
        h(
          'label',
          { class: 'volume' },
          h('h3', null, 'Volume'),
          h('input', {
            type: 'range',
            min: 0,
            max: 100,
            value: Math.round(audio.volume * 100),
            oninput: (e: Event) => audio.setVolume(Number((e.target as HTMLInputElement).value) / 100),
          }),
        ),
        h('h3', null, 'Controls'),
        controlsTable(),
        h('p', { class: 'muted small' }, 'The game saves automatically every minute and when you sleep.'),
      ),
    );
  }

  private renderQuality(): void {
    this.qualityButtons.replaceChildren(
      ...QUALITY_LEVELS.map((level) => {
        const active = level === this.graphics.level;
        return h(
          'button',
          {
            class: `btn choice${active ? ' active' : ''}`,
            'aria-pressed': String(active),
            onclick: () => {
              this.graphics.set(level);
              this.renderQuality();
            },
          },
          level[0].toUpperCase() + level.slice(1),
        );
      }),
      h(
        'button',
        {
          class: `btn choice${this.fps.visible ? ' active' : ''}`,
          'aria-pressed': String(this.fps.visible),
          onclick: () => {
            this.fps.setVisible(!this.fps.visible);
            this.renderQuality();
          },
        },
        'Show FPS',
      ),
    );
  }

  onOpen(): void {
    this.renderQuality();
    this.savedNote.textContent = '';
    this.confirmNewGame = false;
    this.newGameButton.textContent = 'New island';
    this.game.setPaused(true);
  }

  onClose(): void {
    this.game.setPaused(false);
  }
}
