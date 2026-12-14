export type Action =
  | 'forward'
  | 'back'
  | 'left'
  | 'right'
  | 'sprint'
  | 'jump'
  | 'interact'
  | 'interactAlt'
  | 'eat'
  | 'inventory'
  | 'build'
  | 'rotate'
  | 'deconstruct'
  | 'cancel';

/** Physical key codes, so WASD works on any keyboard layout. */
export const DEFAULT_BINDINGS: Record<Action, string[]> = {
  forward: ['KeyW', 'ArrowUp'],
  back: ['KeyS', 'ArrowDown'],
  left: ['KeyA', 'ArrowLeft'],
  right: ['KeyD', 'ArrowRight'],
  sprint: ['ShiftLeft', 'ShiftRight'],
  jump: ['Space'],
  interact: ['KeyE'],
  interactAlt: ['KeyQ'],
  eat: ['KeyF'],
  inventory: ['KeyI', 'Tab'],
  build: ['KeyB'],
  rotate: ['KeyR'],
  deconstruct: ['KeyX'],
  cancel: ['Escape'],
};

/** Display label for the first key bound to an action ("KeyE" → "E"). */
export function keyLabel(action: Action, bindings = DEFAULT_BINDINGS): string {
  const code = bindings[action][0] ?? '?';
  return code.replace(/^Key/, '').replace(/^Digit/, '').replace('ShiftLeft', 'Shift').replace('Escape', 'Esc');
}

const DRAG_THRESHOLD_PX = 5;

/**
 * Polled input. Keyboard state is per frame (isDown / wasPressed). The mouse
 * orbits the camera by dragging with any button; a press-and-release without
 * dragging counts as a click (used for placing buildings).
 */
export class Input {
  private down = new Set<string>();
  private pressed = new Set<string>();
  private bindings = DEFAULT_BINDINGS;

  /** Pointer position in normalised device coordinates (-1..1). */
  readonly pointer = { x: 0, y: 0, insideCanvas: false };
  dragDX = 0;
  dragDY = 0;
  wheel = 0;
  clicked = false;

  private activePointer: number | null = null;
  private dragStart = { x: 0, y: 0 };
  private dragging = false;
  private last = { x: 0, y: 0 };
  private cleanup: Array<() => void> = [];

  constructor(private readonly canvas: HTMLElement) {
    const on = <K extends keyof WindowEventMap>(target: Window | HTMLElement, type: K, fn: (e: WindowEventMap[K]) => void, opts?: AddEventListenerOptions) => {
      target.addEventListener(type, fn as EventListener, opts);
      this.cleanup.push(() => target.removeEventListener(type, fn as EventListener, opts));
    };

    on(window, 'keydown', (e) => {
      if (isTyping(e.target)) return;
      if (e.code === 'Tab' || e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault();
      if (!this.down.has(e.code)) this.pressed.add(e.code);
      this.down.add(e.code);
    });
    on(window, 'keyup', (e) => this.down.delete(e.code));
    on(window, 'blur', () => {
      this.down.clear();
      this.activePointer = null;
    });

    on(canvas, 'contextmenu', (e) => e.preventDefault());
    on(canvas, 'pointerdown', (e) => {
      if (this.activePointer !== null) return;
      this.activePointer = e.pointerId;
      this.dragStart = { x: e.clientX, y: e.clientY };
      this.last = { x: e.clientX, y: e.clientY };
      this.dragging = false;
      canvas.setPointerCapture?.(e.pointerId);
    });
    on(canvas, 'pointermove', (e) => {
      this.updatePointer(e);
      if (e.pointerId !== this.activePointer) return;
      if (!this.dragging && Math.hypot(e.clientX - this.dragStart.x, e.clientY - this.dragStart.y) > DRAG_THRESHOLD_PX) {
        this.dragging = true;
      }
      if (this.dragging) {
        this.dragDX += e.clientX - this.last.x;
        this.dragDY += e.clientY - this.last.y;
      }
      this.last = { x: e.clientX, y: e.clientY };
    });
    const release = (e: PointerEvent) => {
      if (e.pointerId !== this.activePointer) return;
      if (!this.dragging && e.button === 0 && e.type === 'pointerup') this.clicked = true;
      this.activePointer = null;
      this.dragging = false;
    };
    on(canvas, 'pointerup', release);
    on(canvas, 'pointercancel', release);
    on(canvas, 'pointerleave', () => (this.pointer.insideCanvas = false));
    on(canvas, 'wheel', (e) => {
      e.preventDefault();
      this.wheel += Math.sign(e.deltaY);
    }, { passive: false });
  }

  private updatePointer(e: PointerEvent) {
    const r = this.canvas.getBoundingClientRect();
    this.pointer.x = ((e.clientX - r.left) / r.width) * 2 - 1;
    this.pointer.y = -((e.clientY - r.top) / r.height) * 2 + 1;
    this.pointer.insideCanvas = true;
  }

  isDown(action: Action): boolean {
    return this.bindings[action].some((c) => this.down.has(c));
  }

  wasPressed(action: Action): boolean {
    return this.bindings[action].some((c) => this.pressed.has(c));
  }

  /** Consume a press so other systems in the same frame don't also react. */
  consume(action: Action): void {
    this.bindings[action].forEach((c) => this.pressed.delete(c));
  }

  endFrame(): void {
    this.pressed.clear();
    this.dragDX = 0;
    this.dragDY = 0;
    this.wheel = 0;
    this.clicked = false;
  }

  dispose(): void {
    this.cleanup.forEach((fn) => fn());
  }
}

function isTyping(target: EventTarget | null): boolean {
  return target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement;
}
