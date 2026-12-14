export interface Slot {
  item: string;
  count: number;
}

export type MaxStackLookup = (item: string) => number;

/**
 * Slot-based inventory (pure logic, no Three.js). Items stack up to their
 * maxStack; each slot could later carry extra data (e.g. durability).
 */
export class Inventory {
  readonly slots: Array<Slot | null>;
  private listeners = new Set<() => void>();

  constructor(
    readonly size: number,
    private readonly maxStack: MaxStackLookup,
  ) {
    this.slots = new Array(size).fill(null);
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private changed() {
    this.listeners.forEach((fn) => fn());
  }

  count(item: string): number {
    let n = 0;
    for (const s of this.slots) if (s?.item === item) n += s.count;
    return n;
  }

  /** How many of `item` could still be added. */
  room(item: string): number {
    const max = this.maxStack(item);
    let room = 0;
    for (const s of this.slots) {
      if (!s) room += max;
      else if (s.item === item) room += max - s.count;
    }
    return room;
  }

  canFit(item: string, count: number): boolean {
    return this.room(item) >= count;
  }

  /** Adds as many as fit. Returns the number that did NOT fit. */
  add(item: string, count: number): number {
    if (count <= 0) return 0;
    const max = this.maxStack(item);
    let left = count;
    // Top up existing stacks first, then use empty slots.
    for (const s of this.slots) {
      if (left === 0) break;
      if (s && s.item === item && s.count < max) {
        const n = Math.min(max - s.count, left);
        s.count += n;
        left -= n;
      }
    }
    for (let i = 0; i < this.slots.length && left > 0; i++) {
      if (!this.slots[i]) {
        const n = Math.min(max, left);
        this.slots[i] = { item, count: n };
        left -= n;
      }
    }
    if (left !== count) this.changed();
    return left;
  }

  /** Removes exactly `count` or nothing. */
  remove(item: string, count: number): boolean {
    if (count <= 0) return true;
    if (this.count(item) < count) return false;
    let left = count;
    // Take from the smallest stacks first to keep big stacks intact.
    const order = this.slots
      .map((s, i) => ({ s, i }))
      .filter((e) => e.s?.item === item)
      .sort((a, b) => a.s!.count - b.s!.count);
    for (const { s, i } of order) {
      const n = Math.min(s!.count, left);
      s!.count -= n;
      left -= n;
      if (s!.count === 0) this.slots[i] = null;
      if (left === 0) break;
    }
    this.changed();
    return true;
  }

  has(stacks: Array<{ item: string; count: number }>): boolean {
    const need = new Map<string, number>();
    stacks.forEach((s) => need.set(s.item, (need.get(s.item) ?? 0) + s.count));
    for (const [item, n] of need) if (this.count(item) < n) return false;
    return true;
  }

  /** Removes all stacks atomically (all or nothing). */
  removeAll(stacks: Array<{ item: string; count: number }>): boolean {
    if (!this.has(stacks)) return false;
    stacks.forEach((s) => this.remove(s.item, s.count));
    return true;
  }

  clear(): void {
    this.slots.fill(null);
    this.changed();
  }

  serialize(): Array<Slot | null> {
    return this.slots.map((s) => (s ? { ...s } : null));
  }

  deserialize(data: Array<Slot | null>, isKnown: (item: string) => boolean = () => true): void {
    this.slots.fill(null);
    data.slice(0, this.size).forEach((s, i) => {
      if (s && isKnown(s.item) && s.count > 0) this.slots[i] = { item: s.item, count: Math.min(s.count, this.maxStack(s.item)) };
    });
    this.changed();
  }
}
