import type { ItemDef } from './types';

export const ITEMS: ItemDef[] = [
  // Materials
  { id: 'stone', name: 'Stone', icon: '🪨', category: 'material', maxStack: 30, description: 'A fist-sized beach stone.' },
  { id: 'stick', name: 'Stick', icon: '🥢', category: 'material', maxStack: 30, description: 'Driftwood or a fallen branch.' },
  { id: 'fiber', name: 'Plant Fiber', icon: '🌾', category: 'material', maxStack: 40, description: 'Stringy fiber stripped from bushes.' },
  { id: 'cordage', name: 'Cordage', icon: '🧶', category: 'material', maxStack: 30, description: 'Twisted fiber rope. Holds everything together.' },
  { id: 'palm_frond', name: 'Palm Frond', icon: '🌿', category: 'material', maxStack: 30, description: 'Big leaves for thatching.' },
  { id: 'palm_log', name: 'Palm Log', icon: '🪵', category: 'material', maxStack: 12, description: 'A light, straight palm trunk section.' },
  {
    id: 'hardwood_log',
    name: 'Hardwood Log',
    icon: '🪵',
    iconFilter: 'brightness(0.55) saturate(1.4)',
    category: 'material',
    maxStack: 12,
    description: 'Dense jungle wood. Strong enough for stilts.',
  },
  {
    id: 'flint',
    name: 'Flint',
    icon: '🪨',
    iconFilter: 'brightness(0.45) contrast(1.4)',
    category: 'material',
    maxStack: 30,
    description: 'Glassy stone that flakes into sharp edges.',
  },

  // Food & drink
  { id: 'coconut', name: 'Coconut', icon: '🥥', category: 'food', maxStack: 10, food: { thirst: 22, hunger: 8 }, description: 'Water and a bit of flesh. Your first drink.' },
  { id: 'shellfish', name: 'Shellfish', icon: '🦪', category: 'food', maxStack: 15, food: { hunger: 12, thirst: -3 }, description: 'Collected from tide pools at low tide.' },
  { id: 'fish_raw', name: 'Raw Fish', icon: '🐟', category: 'food', maxStack: 10, food: { hunger: 6, health: -4 }, description: 'Better cooked over a fire.' },
  { id: 'fish_cooked', name: 'Grilled Fish', icon: '🍢', category: 'food', maxStack: 10, food: { hunger: 32, health: 4 }, description: 'A proper meal.' },

  // Tools
  { id: 'stone_axe', name: 'Stone Axe', icon: '🪓', category: 'tool', maxStack: 1, tool: { type: 'axe', tier: 1 }, description: 'Chops palm trees.' },
  {
    id: 'flint_axe',
    name: 'Flint Axe',
    icon: '🪓',
    iconFilter: 'hue-rotate(180deg) brightness(0.8)',
    category: 'tool',
    maxStack: 1,
    tool: { type: 'axe', tier: 2 },
    description: 'Sharp enough for hardwood, and faster on palms.',
  },
  { id: 'wooden_spear', name: 'Flint Spear', icon: '🔱', category: 'tool', maxStack: 1, tool: { type: 'spear', tier: 1 }, description: 'For fishing in the shallows.' },
];
