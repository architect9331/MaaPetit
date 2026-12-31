/** 现在做得了哪些菜，各用掉哪些食材 */
import { RECIPES, type Recipe } from '@/catalog/recipes';
import { heldForDish, type Inventory } from '@/records/inventory';
import { collectedRecipeIds, type CookingRecord } from '@/records/cooking';
import { getRecipeStatus, ingredientsFor } from './recipeStatus';

/**
 * 解锁了、读到的食材也够做一份的菜 → 每种食材用几个。自动做菜按设置肯不肯做是另一回事（`autoCookServings`）。没有料理记录或库存时不知道，是空的。
 * `before` 决定先用哪种食材
 */
export function dishesFromStock(
  record: CookingRecord | null,
  inventory: Inventory | null,
  before?: (a: string, b: string) => number,
): Map<Recipe, ReadonlyMap<string, number>> {
  const dishes = new Map<Recipe, ReadonlyMap<string, number>>();
  if (!record || !inventory) return dishes;
  const owned = collectedRecipeIds(record);
  for (const recipe of RECIPES) {
    if (getRecipeStatus(recipe, record, owned.has(recipe.id)).status !== 'unlocked') continue;
    const ingredients = ingredientsFor(recipe, (id) => heldForDish(inventory, id).known, before);
    if (ingredients) dishes.set(recipe, ingredients);
  }
  return dishes;
}
