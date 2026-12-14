import { BUILDABLES } from './buildables';
import { Content } from './Content';
import { ITEMS } from './items';
import { MILESTONES } from './milestones';
import { NODES } from './nodes';
import { RECIPES } from './recipes';

/** Registers the base game's content. Future packs can follow the same shape. */
export function registerBaseContent(content: Content): void {
  content.items.addAll(ITEMS);
  content.recipes.addAll(RECIPES);
  content.nodes.addAll(NODES);
  content.buildables.addAll(BUILDABLES);
  content.milestones.addAll(MILESTONES);
  // "Just a couple of resources": enough for cordage and a first stone axe.
  content.startingItems = [
    { item: 'stone', count: 2 },
    { item: 'stick', count: 2 },
    { item: 'fiber', count: 4 },
  ];
}

export function createBaseContent(): Content {
  const content = new Content();
  registerBaseContent(content);
  const errors = content.validate();
  if (errors.length) throw new Error(`Invalid content:\n${errors.join('\n')}`);
  return content;
}

export type { Content };
