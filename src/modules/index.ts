import type { GameModule } from '../core/Module';
import { UIModule } from '../ui/UIModule';
import { BuildingModule } from './building/BuildingModule';
import { CraftingModule } from './crafting/CraftingModule';
import { InteractionModule } from './interaction/InteractionModule';
import { InventoryModule } from './inventory/InventoryModule';
import { NeedsModule } from './needs/NeedsModule';
import { PlayerModule } from './player/PlayerModule';
import { ProgressionModule } from './progression/ProgressionModule';
import { ResourceNodesModule } from './resources/ResourceNodesModule';
import { TimeModule } from './time/TimeModule';
import { WorldModule } from './world/WorldModule';

/**
 * The game's feature list, in update order. A module can use services from
 * modules above it during init(), and from any module in start().
 *
 * To add a feature (e.g. puzzles), write a GameModule and add it here.
 */
export function createModules(): GameModule[] {
  return [
    new TimeModule(),
    new WorldModule(),
    new InventoryModule(),
    new NeedsModule(),
    new ProgressionModule(),
    new PlayerModule(),
    new ResourceNodesModule(),
    new InteractionModule(),
    new CraftingModule(),
    new BuildingModule(),
    new UIModule(),
  ];
}
