import { describe, expect, it } from 'vitest';
import { EventBus } from '../src/core/EventBus';
import { MemorySaveStorage, SAVE_VERSION, SaveManager, type SaveData } from '../src/core/SaveManager';
import { Services, token } from '../src/core/Services';
import { createBaseContent } from '../src/content';
import { Content } from '../src/content/Content';

describe('EventBus', () => {
  it('delivers typed payloads and unsubscribes', () => {
    const bus = new EventBus<{ ping: { n: number } }>();
    const got: number[] = [];
    const off = bus.on('ping', (e) => got.push(e.n));
    bus.emit('ping', { n: 1 });
    off();
    bus.emit('ping', { n: 2 });
    expect(got).toEqual([1]);
  });

  it('keeps going when a handler throws', () => {
    const bus = new EventBus<{ ping: Record<string, never> }>();
    let reached = false;
    const orig = console.error;
    console.error = () => {};
    bus.on('ping', () => {
      throw new Error('boom');
    });
    bus.on('ping', () => (reached = true));
    bus.emit('ping', {});
    console.error = orig;
    expect(reached).toBe(true);
  });

  it('once() fires a single time', () => {
    const bus = new EventBus<{ ping: Record<string, never> }>();
    let n = 0;
    bus.once('ping', () => n++);
    bus.emit('ping', {});
    bus.emit('ping', {});
    expect(n).toBe(1);
  });
});

describe('Services', () => {
  it('provides and resolves by token', () => {
    const s = new Services();
    const t = token<{ hello: string }>('greeter');
    s.provide(t, { hello: 'world' });
    expect(s.get(t).hello).toBe('world');
    expect(() => s.provide(t, { hello: 'again' })).toThrow();
    expect(() => s.get(token('missing'))).toThrow(/not available/);
  });
});

describe('SaveManager', () => {
  const modules = [
    { id: 'a', value: 1, save() { return { value: this.value }; }, load(d: unknown) { this.value = (d as { value: number }).value; } },
    { id: 'b', save: () => undefined },
  ];

  it('round-trips module slices', () => {
    const storage = new MemorySaveStorage();
    const sm = new SaveManager(storage, 'k');
    sm.write(sm.collect(42, modules));
    const read = sm.read()!;
    expect(read.seed).toBe(42);
    expect(read.modules).toEqual({ a: { value: 1 } });
    const target = { id: 'a', value: 0, load(d: unknown) { this.value = (d as { value: number }).value; } };
    sm.apply(read, [target]);
    expect(target.value).toBe(1);
  });

  it('returns null for corrupt saves', () => {
    const storage = new MemorySaveStorage();
    storage.write('k', '{not json');
    expect(new SaveManager(storage, 'k').read()).toBeNull();
  });

  it('runs migrations up to the current version', () => {
    const storage = new MemorySaveStorage();
    const old: SaveData = { version: SAVE_VERSION - 1, savedAt: 0, seed: 1, modules: { a: { v: 1 } } };
    storage.write('k', JSON.stringify(old));
    const sm = new SaveManager(storage, 'k', {
      [SAVE_VERSION - 1]: (s) => ({ ...s, modules: { a: { value: (s.modules.a as { v: number }).v } } }),
    });
    const read = sm.read()!;
    expect(read.version).toBe(SAVE_VERSION);
    expect(read.modules.a).toEqual({ value: 1 });
  });

  it('rejects saves from a newer game version', () => {
    const storage = new MemorySaveStorage();
    storage.write('k', JSON.stringify({ version: SAVE_VERSION + 1, savedAt: 0, seed: 1, modules: {} }));
    const orig = console.warn;
    console.warn = () => {};
    expect(new SaveManager(storage, 'k').read()).toBeNull();
    console.warn = orig;
  });

  it('isolates a module that fails to load', () => {
    const sm = new SaveManager(new MemorySaveStorage(), 'k');
    const ok = { id: 'ok', loaded: false, load() { this.loaded = true; } };
    const orig = console.error;
    console.error = () => {};
    sm.apply({ version: SAVE_VERSION, savedAt: 0, seed: 1, modules: {} }, [{ id: 'bad', load: () => { throw new Error('x'); } }, ok]);
    console.error = orig;
    expect(ok.loaded).toBe(true);
  });
});

describe('Content', () => {
  it('base content is valid', () => {
    expect(() => createBaseContent()).not.toThrow();
  });

  it('starting items can make cordage and a stone axe', () => {
    const c = createBaseContent();
    const have = new Map(c.startingItems.map((s) => [s.item, s.count]));
    const use = (item: string, n: number) => {
      expect(have.get(item) ?? 0).toBeGreaterThanOrEqual(n);
      have.set(item, (have.get(item) ?? 0) - n);
    };
    c.recipes.get('cordage').inputs.forEach((s) => use(s.item, s.count));
    have.set('cordage', 1);
    c.recipes.get('stone_axe').inputs.forEach((s) => use(s.item, s.count));
  });

  it('validate() reports broken references', () => {
    const c = new Content();
    c.recipes.add({ id: 'r', output: { item: 'nope', count: 1 }, inputs: [], time: 1, requires: 'missing' });
    const errors = c.validate();
    expect(errors.some((e) => e.includes('unknown item "nope"'))).toBe(true);
    expect(errors.some((e) => e.includes('unknown milestone "missing"'))).toBe(true);
  });

  it('every tool requirement can be satisfied by some item', () => {
    const c = createBaseContent();
    for (const n of c.nodes.all()) {
      for (const a of n.actions) {
        if (a.tool) expect(c.toolName(a.tool.type, a.tool.tier)).not.toMatch(/tier/);
      }
    }
  });
});
