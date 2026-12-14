import type { RecipeDef } from '../../content/types';
import type { GameContext, GameModule } from '../../core/Module';
import {
  Tokens,
  type BuildingService,
  type CraftCheck,
  type CraftingService,
  type InteractionService,
  type InventoryService,
  type PlayerService,
  type ProgressionService,
  type UIService,
} from '../../services';

const STATION_RADIUS = 4;

export function checkRecipe(
  recipe: RecipeDef,
  has: (item: string) => number,
  ctx: { unlocked: boolean; stations: Set<string>; canFitOutput: boolean },
): CraftCheck {
  const missing = recipe.inputs
    .map((s) => ({ item: s.item, count: s.count - has(s.item) }))
    .filter((s) => s.count > 0);
  const needsStation = recipe.station && !ctx.stations.has(recipe.station) ? recipe.station : undefined;
  return {
    ok: missing.length === 0 && ctx.unlocked && !needsStation && ctx.canFitOutput,
    missing,
    locked: !ctx.unlocked,
    needsStation,
    noRoom: !ctx.canFitOutput,
  };
}

export class CraftingModule implements GameModule, CraftingService {
  readonly id = 'crafting';
  private ctx!: GameContext;
  private inventory!: InventoryService;
  private progression!: ProgressionService;
  private interaction!: InteractionService;
  private building!: BuildingService;
  private player!: PlayerService;
  private ui!: UIService;

  init(ctx: GameContext): void {
    this.ctx = ctx;
    ctx.services.provide(Tokens.crafting, this);
  }

  start(ctx: GameContext): void {
    this.inventory = ctx.services.get(Tokens.inventory);
    this.progression = ctx.services.get(Tokens.progression);
    this.interaction = ctx.services.get(Tokens.interaction);
    this.building = ctx.services.get(Tokens.building);
    this.player = ctx.services.get(Tokens.player);
    this.ui = ctx.services.get(Tokens.ui);
  }

  check(recipeId: string): CraftCheck {
    const recipe = this.ctx.content.recipes.get(recipeId);
    // Inputs are consumed first, so if they free a slot the output still fits.
    const freesSlot = recipe.inputs.some((s) => this.inventory.count(s.item) === s.count);
    return checkRecipe(recipe, (i) => this.inventory.count(i), {
      unlocked: this.progression.isUnlocked(recipe.requires),
      stations: this.building.stationsNear(this.player.position, STATION_RADIUS),
      canFitOutput: freesSlot || this.inventory.canFit(recipe.output.item, recipe.output.count),
    });
  }

  craft(recipeId: string): boolean {
    const recipe = this.ctx.content.recipes.get(recipeId);
    const result = this.check(recipeId);
    if (!result.ok) return false;
    const out = this.ctx.content.items.get(recipe.output.item);
    return this.interaction.startWork({
      label: `Crafting ${out.name}`,
      duration: recipe.time,
      anim: 'craft',
      onComplete: () => {
        // Re-check: the inventory may have changed while working.
        if (!this.check(recipeId).ok || !this.inventory.takeAll(recipe.inputs)) {
          this.ui.toast(`Couldn't finish ${out.name}.`, 'warn');
          return;
        }
        this.inventory.inventory.add(recipe.output.item, recipe.output.count);
        this.ctx.events.emit('item:crafted', { recipe: recipe.id, item: recipe.output.item, count: recipe.output.count });
      },
    });
  }
}
