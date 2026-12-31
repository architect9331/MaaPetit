import { CookingCollectionPanel, type ProgressStat } from './CookingRecipeStatus';
import {
  COOKING_APPLIANCES,
  RECIPES,
  DISH_CATEGORIES,
  getApplianceLabel,
  getCategoryLabel,
  isZeroRareRecipe,
  type Recipe,
} from '@/catalog/recipes';
import { markDishes } from '@/records/cooking/store';

const idsOf = (matches: (recipe: Recipe) => boolean) => RECIPES.filter(matches).map(({ id }) => id);

export function CookingRecipeCollection({ owned, onClose }: { owned: ReadonlySet<string>; onClose: () => void }) {
  const stat = (id: string, label: string, ids: readonly string[]): ProgressStat =>
    ({ id, label, owned: ids.filter((recipeId) => owned.has(recipeId)).length, total: ids.length });
  return (
    <CookingCollectionPanel
      owned={owned.size}
      total={RECIPES.length}
      appliances={COOKING_APPLIANCES.map(({ id }) => stat(id, getApplianceLabel(id), idsOf((recipe) => recipe.appliance === id)))}
      categories={DISH_CATEGORIES.map(({ id }) => stat(id, getCategoryLabel(id), idsOf((recipe) => recipe.category === id)))}
      onMarkZeroRare={() => void markDishes(idsOf(isZeroRareRecipe), true)}
      onClearOwned={() => void markDishes(owned, false)}
      onToggleCategory={(category, selectAll) => void markDishes(idsOf((recipe) => recipe.category === category), selectAll)}
      onClose={onClose}
    />
  );
}
