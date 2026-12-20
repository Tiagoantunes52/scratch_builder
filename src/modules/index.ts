import type { GameModule } from '../core/Module';
import { UIModule } from '../ui/UIModule';
import { AudioModule } from './audio/AudioModule';
import { BenchmarkModule } from './benchmark/BenchmarkModule';
import { BirdsModule } from './birds/BirdsModule';
import { BuildingModule } from './building/BuildingModule';
import { CraftingModule } from './crafting/CraftingModule';
import { InteractionModule } from './interaction/InteractionModule';
import { InventoryModule } from './inventory/InventoryModule';
import { NeedsModule } from './needs/NeedsModule';
import { PlayerModule } from './player/PlayerModule';
import { ProgressionModule } from './progression/ProgressionModule';
import { ResourceNodesModule } from './resources/ResourceNodesModule';
import { TimeModule } from './time/TimeModule';
import { CLEAR, presetWeather } from './weather/forecast';
import { WeatherModule } from './weather/WeatherModule';
import { WorldModule } from './world/WorldModule';

/**
 * The game's feature list, in update order. A module can use services from
 * modules above it during init(), and from any module in start().
 *
 * To add a feature (e.g. puzzles), write a GameModule and add it here.
 *
 * `benchmarkSeconds` adds the rendering benchmark (`?perf`), `weather` fixes
 * the weather (`?weather=storm`). Benchmarks have fair weather unless told otherwise.
 */
export function createModules({ benchmarkSeconds, weather }: { benchmarkSeconds?: number; weather?: string | null } = {}): GameModule[] {
  return [
    new TimeModule(),
    new WeatherModule(presetWeather(weather) ?? (benchmarkSeconds ? CLEAR : undefined)),
    new WorldModule(),
    new BirdsModule(),
    new InventoryModule(),
    new NeedsModule(),
    new ProgressionModule(),
    new PlayerModule(),
    ...(benchmarkSeconds ? [new BenchmarkModule(benchmarkSeconds)] : []),
    new ResourceNodesModule(),
    new InteractionModule(),
    new CraftingModule(),
    new BuildingModule(),
    new AudioModule(),
    new UIModule(),
  ];
}
