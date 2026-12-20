import Stats from 'three/examples/jsm/libs/stats.module.js';

const STORAGE_KEY = 'scratch_builder.fps.v1';

/**
 * The stats.js frame counter. Click it to switch between frames per second,
 * milliseconds per frame and (in some browsers) memory.
 */
export class FpsCounter {
  private readonly stats = new Stats();
  private shown = readShown();

  constructor() {
    // stats.js pins itself to the window's corner; the stylesheet places it in the HUD instead.
    this.element.removeAttribute('style');
    this.element.className = 'fps-counter';
    this.stats.showPanel(0);
    this.element.hidden = !this.shown;
  }

  get element(): HTMLElement {
    return this.stats.dom;
  }

  get visible(): boolean {
    return this.shown;
  }

  setVisible(visible: boolean): void {
    this.shown = visible;
    this.element.hidden = !visible;
    try {
      localStorage.setItem(STORAGE_KEY, visible ? 'on' : 'off');
    } catch {
      // Private browsing: it just lasts for this session.
    }
  }

  /** Call once per displayed frame. */
  frame(): void {
    this.stats.update();
  }
}

function readShown(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) !== 'off';
  } catch {
    return true;
  }
}
