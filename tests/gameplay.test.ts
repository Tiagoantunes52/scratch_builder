import { describe, expect, it } from 'vitest';
import { createBaseContent } from '../src/content';
import { checkRecipe } from '../src/modules/crafting/CraftingModule';
import { Inventory } from '../src/modules/inventory/Inventory';
import { BuildGrid, cellEdges, edgeInfo, nearestEdge } from '../src/modules/building/BuildGrid';

const stacks: Record<string, number> = { stone: 30, palm_log: 12, axe: 1 };
const inv = (size = 4) => new Inventory(size, (id) => stacks[id] ?? 10);

describe('Inventory', () => {
  it('stacks up to maxStack and reports overflow', () => {
    const i = inv(2);
    expect(i.add('stone', 45)).toBe(0);
    expect(i.slots.map((s) => s?.count)).toEqual([30, 15]);
    expect(i.add('stone', 20)).toBe(5);
    expect(i.count('stone')).toBe(60);
    expect(i.canFit('palm_log', 1)).toBe(false);
  });

  it('removes all-or-nothing', () => {
    const i = inv();
    i.add('stone', 5);
    expect(i.remove('stone', 6)).toBe(false);
    expect(i.count('stone')).toBe(5);
    expect(i.remove('stone', 5)).toBe(true);
    expect(i.slots.every((s) => s === null)).toBe(true);
  });

  it('removeAll is atomic across items', () => {
    const i = inv();
    i.add('stone', 3);
    i.add('palm_log', 1);
    expect(i.removeAll([{ item: 'stone', count: 2 }, { item: 'palm_log', count: 2 }])).toBe(false);
    expect(i.count('stone')).toBe(3);
    expect(i.removeAll([{ item: 'stone', count: 2 }, { item: 'palm_log', count: 1 }])).toBe(true);
    expect(i.count('stone')).toBe(1);
  });

  it('serializes and drops unknown items on load', () => {
    const i = inv();
    i.add('stone', 7);
    i.add('axe', 1);
    const data = i.serialize();
    const j = inv();
    j.deserialize(data, (id) => id !== 'axe');
    expect(j.count('stone')).toBe(7);
    expect(j.count('axe')).toBe(0);
  });

  it('notifies listeners on change', () => {
    const i = inv();
    let n = 0;
    i.onChange(() => n++);
    i.add('stone', 1);
    i.remove('stone', 1);
    i.add('stone', 0);
    expect(n).toBe(2);
  });
});

describe('Crafting checks', () => {
  const content = createBaseContent();
  const axe = content.recipes.get('stone_axe');
  const have = (m: Record<string, number>) => (item: string) => m[item] ?? 0;

  it('lists missing inputs', () => {
    const r = checkRecipe(axe, have({ stone: 1 }), { unlocked: true, stations: new Set(), canFitOutput: true });
    expect(r.ok).toBe(false);
    expect(r.missing.map((m) => m.item).sort()).toEqual(['cordage', 'stick']);
  });

  it('respects locks and stations', () => {
    const cook = content.recipes.get('cook_fish');
    const base = { fish_raw: 1 };
    expect(checkRecipe(cook, have(base), { unlocked: true, stations: new Set(), canFitOutput: true }).needsStation).toBe('campfire');
    expect(checkRecipe(cook, have(base), { unlocked: true, stations: new Set(['campfire']), canFitOutput: true }).ok).toBe(true);
    const spear = content.recipes.get('wooden_spear');
    expect(checkRecipe(spear, have({ stick: 2, flint: 1, cordage: 1 }), { unlocked: false, stations: new Set(), canFitOutput: true }).locked).toBe(true);
  });
});

describe('BuildGrid', () => {
  const C = 2;

  it('maps edges to the two cells they separate', () => {
    expect(edgeInfo('x:3:5', C).cells).toEqual([
      [3, 4],
      [3, 5],
    ]);
    expect(edgeInfo('z:3:5', C).cells).toEqual([
      [2, 5],
      [3, 5],
    ]);
    // A cell's four edges each list that cell as a neighbour.
    for (const e of cellEdges(1, 1)) {
      expect(edgeInfo(e, C).cells.some(([i, k]) => i === 1 && k === 1)).toBe(true);
    }
  });

  it('finds the nearest edge to a point', () => {
    expect(nearestEdge(1.0, 0.1, C).key).toBe('x:0:0');
    expect(nearestEdge(3.9, 1.0, C).key).toBe('z:2:0');
  });

  it('shares walls between neighbours and cascades removals', () => {
    const g = new BuildGrid(C);
    g.addPlatform(0, 0, { uid: 1, top: 1.5 });
    g.addPlatform(1, 0, { uid: 2, top: 1.5 });
    expect(g.neighbourTop(2, 0)).toBe(1.5);
    g.addEdge('z:1:0', { uid: 3, kind: 'wall' }); // between the two tiles
    g.addEdge('x:0:0', { uid: 4, kind: 'wall' }); // outer south wall of tile 0
    g.addRoof(0, 0, 5);
    g.addEdge('z:0:0', { uid: 6, kind: 'ramp', outward: [-1, 0] });
    expect(g.isCellFree(-1, 0)).toBe(false);

    // Removing tile 0 takes its roof, outer wall and steps, but the shared wall stays (tile 1 still holds it).
    expect(g.dependentsOfPlatform(0, 0).sort()).toEqual([4, 5, 6]);
    g.removePiece(6);
    expect(g.isCellFree(-1, 0)).toBe(true);
  });
});
