import './styles.css';
import * as THREE from 'three';
import { AssetLibrary } from './assets/AssetLibrary';
import { applyAssetBindings } from './assets/bindings';
import { CONFIG } from './config';
import { createBaseContent } from './content';
import { Game, RENDERER_OPTIONS } from './core/Game';
import { GraphicsSettings } from './core/graphics';
import { randomSeed } from './core/rng';
import { LocalSaveStorage, SaveManager, type Migration, type SaveData } from './core/SaveManager';
import { createModules } from './modules';
import { Tokens } from './services';
import { initPhysics } from './world/Physics';
import { h } from './ui/dom';
import { controlsTable } from './ui/PauseMenu';

/** Save migrations: MIGRATIONS[n] upgrades a version-n save to n+1. */
const MIGRATIONS: Record<number, Migration> = {};

const app = document.getElementById('app')!;
const content = createBaseContent();
const saves = new SaveManager(new LocalSaveStorage(), CONFIG.save.key, MIGRATIONS);
const params = new URLSearchParams(location.search);
const graphics = new GraphicsSettings(params.get('quality'));
/** `?perf` runs the rendering benchmark; `?perf=20` makes it 20 seconds long. */
const benchmarkSeconds = params.has('perf') ? Number(params.get('perf')) || 90 : undefined;

declare global {
  interface Window {
    /** Handy in the browser console: __game.ctx.services, __game.saveNow()… */
    __game?: Game;
    /** Service tokens, e.g. __game.ctx.services.get(__tokens.inventory). */
    __tokens?: typeof Tokens;
  }
}

let assetsReady: Promise<AssetLibrary> | null = null;
let physicsReady: Promise<void> | null = null;

/** Load the art once; every island after that reuses it. */
function loadAssets(renderer: THREE.WebGLRenderer, onProgress: (text: string, fraction: number) => void): Promise<AssetLibrary> {
  if (!assetsReady) {
    const lib = new AssetLibrary();
    assetsReady = lib
      .load((done, total) => onProgress(total ? `Loading island art… ${done}/${total}` : 'Loading island art…', total ? done / total : 0), renderer)
      .then(() => {
        const bound = applyAssetBindings(lib);
        if (bound.length) console.info(`[assets] using real models for: ${bound.join(', ')}`);
        return lib;
      });
  }
  return assetsReady;
}

async function startGame(save: SaveData | null, seed: number) {
  const label = h('div', null, 'Washing ashore…');
  const fill = h('div', { class: 'loading-fill' });
  app.replaceChildren(h('div', { class: 'loading' }, h('div', { class: 'loading-box' }, label, h('div', { class: 'loading-bar' }, fill))));
  // Create the renderer before loading assets: KTX2Loader needs its GPU capabilities.
  const renderer = new THREE.WebGLRenderer(RENDERER_OPTIONS);
  // The physics engine (WebAssembly) and the art load side by side.
  physicsReady ??= initPhysics();
  const [assets] = await Promise.all([
    loadAssets(renderer, (text, f) => {
      label.textContent = text;
      fill.style.width = `${Math.round(f * 100)}%`;
    }),
    physicsReady,
  ]);
  label.textContent = 'Washing ashore…';
  fill.style.width = '100%';
  // Let the loading text paint before the (short) island generation.
  setTimeout(() => {
    try {
      app.replaceChildren();
      const game = new Game({
        assets,
        renderer,
        container: app,
        content,
        modules: createModules({ benchmarkSeconds, weather: params.get('weather') }),
        seed: save?.seed ?? seed,
        save,
        graphics,
        saveManager: saves,
        onNewGame: () => {
          // Tear down the current island and start a fresh one in place.
          saves.clear();
          window.__game?.dispose();
          window.__game = undefined;
          void startGame(null, randomSeed());
        },
      });
      window.__game = game;
      window.__tokens = Tokens;
      game.start();
      if (!save) game.saveNow();
    } catch (err) {
      console.error(err);
      app.replaceChildren(
        h(
          'div',
          { class: 'start-screen' },
          h('div', { class: 'start-card' }, h('h1', null, 'Something went wrong'), h('p', { class: 'muted' }, 'The game could not start. Your browser may not support WebGL 2.'), h('pre', { class: 'error-box' }, String(err))),
        ),
      );
    }
  }, 30);
}

function showStartScreen() {
  const existing = saves.read();
  const newGame = () => {
    saves.clear();
    void startGame(null, Number(params.get('seed')) || randomSeed());
  };
  const buttons = h(
    'div',
    { class: 'menu-buttons' },
    existing ? h('button', { class: 'btn primary', onclick: () => void startGame(existing, existing.seed) }, 'Continue') : null,
    h('button', { class: existing ? 'btn' : 'btn primary', onclick: newGame }, existing ? 'New island' : 'Start'),
    existing ? h('span', { class: 'muted small' }, `Last saved ${new Date(existing.savedAt).toLocaleString()}`) : null,
  );
  app.replaceChildren(
    h(
      'div',
      { class: 'start-screen' },
      h(
        'div',
        { class: 'start-card' },
        h('h1', null, '🌴 Scratch Builder'),
        h('p', { class: 'tagline' }, 'Wash ashore with almost nothing. Gather, craft and build a homestead on a tropical island.'),
        buttons,
        h('h3', { class: 'muted small' }, 'Controls'),
        controlsTable(),
      ),
    ),
  );
}

// Start downloading the physics engine right away, while the start screen shows.
physicsReady = initPhysics();

// ?seed=123 jumps straight into a new island with that seed (handy for testing).
if (params.has('seed')) {
  saves.clear();
  // Drop the parameter so a page reload continues instead of starting over.
  history.replaceState(null, '', location.pathname + (params.has('continue') ? '?continue' : ''));
  void startGame(null, Number(params.get('seed')) || randomSeed());
} else if (params.has('continue') && saves.read()) {
  const s = saves.read()!;
  void startGame(s, s.seed);
} else {
  showStartScreen();
}
