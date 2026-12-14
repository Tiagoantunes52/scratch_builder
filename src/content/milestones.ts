import type { MilestoneDef } from './types';

/**
 * Milestones guide the player (the first incomplete one is the current
 * objective) and gate content via `requires`. Every completion emits
 * `progression:milestone`, which is the hook for future puzzles/side quests.
 */
export const MILESTONES: MilestoneDef[] = [
  {
    id: 'cordage',
    order: 10,
    title: 'Twisted Fiber',
    hint: 'Open your bag (I) and twist plant fiber into cordage.',
    check: (s) => (s.crafted.cordage ?? 0) >= 1,
  },
  {
    id: 'first_tool',
    order: 20,
    title: 'Toolmaker',
    hint: 'Craft a Stone Axe from a stone, a stick and cordage.',
    check: (s) => (s.crafted.stone_axe ?? 0) >= 1,
  },
  {
    id: 'first_fire',
    order: 30,
    title: 'Fire Keeper',
    hint: 'Gather stones and sticks, then build a campfire (B).',
    check: (s) => (s.placed.campfire ?? 0) >= 1,
  },
  {
    id: 'first_shelter',
    order: 40,
    title: 'A Roof of Leaves',
    hint: 'Chop palms for fronds and build a lean-to.',
    check: (s) => (s.placed.lean_to ?? 0) >= 1,
    unlocks: ['Stilt platforms, walls, roofs and steps'],
  },
  {
    id: 'fresh_water',
    order: 50,
    title: 'Fresh Water',
    hint: 'Find the freshwater spring inland and drink from it.',
    check: (s) => (s.actions['spring:drink'] ?? 0) >= 1,
  },
  {
    id: 'flint',
    order: 60,
    title: 'Sharper Edges',
    hint: 'Climb to the rocky highlands and break off some flint.',
    check: (s) => (s.gathered.flint ?? 0) >= 1,
    unlocks: ['Flint Axe', 'Flint Spear'],
  },
  {
    id: 'fisher',
    order: 70,
    title: 'Spear Fisher',
    hint: 'Craft a spear and catch a fish in the shallows. Cook it on a fire.',
    check: (s) => (s.gathered.fish_raw ?? 0) >= 1,
  },
  {
    id: 'hardwood',
    order: 80,
    title: 'Heartwood',
    hint: 'Fell a hardwood tree in the jungle with a Flint Axe.',
    check: (s) => (s.gathered.hardwood_log ?? 0) >= 1,
  },
  {
    id: 'stilt_house',
    order: 90,
    title: 'Home on Stilts',
    hint: 'Build a stilt platform with at least three walls and a roof.',
    check: (s) =>
      (s.placed.platform ?? 0) >= 1 && (s.placed.wall ?? 0) + (s.placed.doorway ?? 0) >= 3 && (s.placed.roof ?? 0) >= 1,
  },
];
