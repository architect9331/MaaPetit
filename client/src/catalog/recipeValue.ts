import { perfectSale } from './cookingSale';
import type { CuisineRecipe, IngredientSlot } from './cuisineRecipes';
import {
  getMaterialCookingCost,
  getMaterialSellPrice,
  getSlotCandidateMaterials,
  type MaterialPriceEntry,
} from './materialPrices';

export interface RecipeValue {
  /** 每格都用最便宜的食材时，这些食材一共值多少碎钱（分星级的按 1 星，不算「瘦小」的作物） */
  cost: number;
  /** 用它们做成菜，完美熟练度时卖多少碎钱 */
  sale: number;
  /** 每格的最低价，和这个价的食材 */
  slots: readonly { slot: IngredientSlot; price: number; materials: readonly MaterialPriceEntry[] }[];
}

const values = new Map<string, RecipeValue | null>();

/** 一道菜的材料价和卖价；没有固定食材的菜（神秘料理、奇迹盛宴）是 null */
export function recipeValue(recipe: CuisineRecipe): RecipeValue | null {
  let value = values.get(recipe.id);
  if (value === undefined) {
    value = calculate(recipe);
    values.set(recipe.id, value);
  }
  return value;
}

/** 「瘦小」的作物是减产的，价钱减半，平时不会专门拿来做菜 */
const isStunted = ({ category, quality }: MaterialPriceEntry) => category === 'crop' && quality === 0;

function calculate(recipe: CuisineRecipe): RecipeValue | null {
  const slots = recipe.ingredients.map((slot) => {
    const candidates = getSlotCandidateMaterials(slot, recipe.appliance).filter((material) => !isStunted(material));
    const price = Math.min(...candidates.map((material) => getMaterialCookingCost(material)));
    return { slot, price, materials: candidates.filter((material) => getMaterialCookingCost(material) === price) };
  });
  if (!slots.length || slots.some(({ materials }) => !materials.length)) return null;
  // 同样便宜的食材卖价可能不同（要买的按买价算）：取卖价高的
  const resale = slots.reduce((sum, { materials }) => sum + Math.max(...materials.map((material) => getMaterialSellPrice(material))), 0);
  return { cost: slots.reduce((sum, { price }) => sum + price, 0), sale: perfectSale(resale).sale, slots };
}

/** 性价比：每花 1 碎钱的材料恢复多少力气 */
export function staminaPerCoin(recipe: CuisineRecipe): number | null {
  const value = recipeValue(recipe);
  return value && recipe.stamina !== null ? recipe.stamina / value.cost : null;
}

/** 做成菜卖掉，比材料本身多得多少碎钱 */
export function cookingProfit(recipe: CuisineRecipe): number | null {
  const value = recipeValue(recipe);
  return value && value.sale - value.cost;
}

export type RecipeSortMode = 'default' | 'stamina_desc' | 'efficiency_desc' | 'profit_desc';

const SORT_VALUES: Readonly<Record<Exclude<RecipeSortMode, 'default'>, (recipe: CuisineRecipe) => number | null>> = {
  stamina_desc: (recipe) => recipe.stamina,
  efficiency_desc: staminaPerCoin,
  profit_desc: cookingProfit,
};

/** 从高到低，算不出的放最后；相同时力气多的在前，再相同时食材少的在前 */
export function sortRecipes(recipes: readonly CuisineRecipe[], sortBy: RecipeSortMode): CuisineRecipe[] {
  if (sortBy === 'default') return [...recipes];
  const valueOf = SORT_VALUES[sortBy];
  const keyed = recipes.map((recipe) => ({ recipe, value: valueOf(recipe) ?? Number.NEGATIVE_INFINITY }));
  return keyed.sort((a, b) =>
    (a.value === b.value ? 0 : b.value - a.value)
    || (b.recipe.stamina ?? -1) - (a.recipe.stamina ?? -1)
    || a.recipe.ingredients.length - b.recipe.ingredients.length).map(({ recipe }) => recipe);
}
