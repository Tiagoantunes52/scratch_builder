import type { RecipeDef } from './types';

export const RECIPES: RecipeDef[] = [
  { id: 'cordage', output: { item: 'cordage', count: 1 }, inputs: [{ item: 'fiber', count: 3 }], time: 1.5 },
  {
    id: 'stone_axe',
    output: { item: 'stone_axe', count: 1 },
    inputs: [
      { item: 'stone', count: 1 },
      { item: 'stick', count: 1 },
      { item: 'cordage', count: 1 },
    ],
    time: 3,
  },
  {
    id: 'wooden_spear',
    output: { item: 'wooden_spear', count: 1 },
    inputs: [
      { item: 'stick', count: 2 },
      { item: 'flint', count: 1 },
      { item: 'cordage', count: 1 },
    ],
    time: 3,
    requires: 'flint',
  },
  {
    id: 'flint_axe',
    output: { item: 'flint_axe', count: 1 },
    inputs: [
      { item: 'flint', count: 2 },
      { item: 'stick', count: 1 },
      { item: 'cordage', count: 2 },
    ],
    time: 4,
    requires: 'flint',
  },
  {
    id: 'cook_fish',
    output: { item: 'fish_cooked', count: 1 },
    inputs: [{ item: 'fish_raw', count: 1 }],
    time: 4,
    station: 'campfire',
  },
];
