/**
 * 自动做菜现在会不会做一道菜，做得了几份。要放「+自动做菜」、要列出现在做得了的菜，都问这里。
 *
 * 和「食材够不够」（`hasIngredientsFor`）是两个问题：食材够的菜里，有很多自动做菜按设置不做，默认只用到蓝色食材。
 */
import type { Recipe } from '@/catalog/recipes';
import { wholeRecipeMarks } from '@/records/cooking';
import { UNLIMITED, type AutoCookPlan, type AutoCookPlanEntry } from './cookingAutoCookPlan';
import { isUnlearned } from './autoCookDishes';
import { estimateServings, type StockLimits } from './cookingPlanStock';
import { hasGaps, type Inventory } from '@/records/inventory';
import type { CookingRecord } from '@/records/cooking';
import type { GroupMembers } from '@/records/ingredientGroups';
import { getRecipeStatus } from '@/records/recipeStatus';

/** 「自动做菜」页签的设置，和里面用到的食材组（`useAutoCookSettings`） */
export interface AutoCookSettings {
  plan: AutoCookPlan;
  /** 还没读到时是 null */
  groups: GroupMembers | null;
}

export interface AutoCookServings {
  /** 学会了。没学会的和待掌握的会跳过，要先探索 */
  learned: boolean;
  /** 读到的食材里，设置让用的够做几份；说不准时是 null：能用的食材有没读全的，还没有库存，或者选的食材组还没读到 */
  servings: number | null;
}

/** 值得加进清单：做得出这么多份，或者说不准。没学会的也算：加的时候会先问要不要去探索 */
export const worthPlanning = ({ learned, servings }: AutoCookServings, portions: number): boolean => !learned || servings === null || servings >= portions;

/** 清单里的一道菜够做几份：`known` 按读到的数量，`possible` 把没看清的也当作有。说不准，或者还没有库存时是 null */
export interface PlanServings {
  known: number | null;
  possible: number | null;
}

export function planServings(recipe: Recipe, { materials }: AutoCookPlanEntry, inventory: Inventory | null, limits: StockLimits): PlanServings {
  const known = estimateServings(recipe, inventory, limits, materials);
  const possible = known && inventory && hasGaps(inventory) ? estimateServings(recipe, inventory, limits, materials, undefined, 'possible') : known;
  return { known, possible };
}

/** 肯定做不到清单里写的份数：没看清的都当作有也不够。做到食材用完的，一份也做不了才算 */
export const fallsShort = ({ portions }: AutoCookPlanEntry, { possible }: PlanServings): boolean => possible !== null && possible < (portions === UNLIMITED ? 1 : portions);

export function autoCookServings(recipe: Recipe, record: CookingRecord | null, inventory: Inventory | null, { plan, groups }: AutoCookSettings): AutoCookServings {
  const collected = wholeRecipeMarks(record)?.has(recipe.id) ?? null;
  return {
    learned: !isUnlearned(getRecipeStatus(recipe, record, collected ?? false), recipe, collected),
    servings: estimateServings(recipe, inventory, { ...plan, groups }, plan.entries.find((entry) => entry.recipe === recipe.id)?.materials),
  };
}
