/**
 * Which dishes the lists of 自动做菜 and 自动探索 take: by category, number of slots, and whether the
 * game has learned them.
 */
import type { Recipe, DishCategoryId } from '@/catalog/recipes';
import type { RecipeStatusInfo } from '@/records/recipeStatus';

/**
 * 自动做菜能做的分类：菜谱列表四个页签的菜在灶台做；自由烹饪专属的菜（什锦类）智能体在自由烹饪里一次做一份。
 * 奇迹盛宴、神秘料理不在列表里，也不能在自由烹饪里做。
 */
export const AUTO_COOK_CATEGORIES: readonly DishCategoryId[] = ['simple', 'signature', 'banquet', 'secret', 'free'];
/** 「自动探索」的分类和自动做菜一样：自由烹饪专属的菜不在菜谱列表里，智能体直接到自由烹饪试做 */
export const EXPLORE_CATEGORIES: readonly DishCategoryId[] = AUTO_COOK_CATEGORIES;

export function plannable(recipe: Recipe): boolean {
  return AUTO_COOK_CATEGORIES.includes(recipe.category);
}

export function explorePlannable(recipe: Recipe): boolean {
  return EXPLORE_CATEGORIES.includes(recipe.category);
}

/** 托盘最多放几份食材：自由烹饪和「探索菜肴」页一样是 4 份（菜谱的格数上限） */
export const SLOT_LIMIT = 4;

/** 智能体能不能探索这道菜：菜谱列表里的菜在它的「探索菜肴」页做，自由烹饪专属的菜在自由烹饪做，都最多 4 格 */
export function fitsTray(recipe: Recipe): boolean {
  return recipe.ingredients.length <= SLOT_LIMIT;
}

/**
 * 还没学会的菜：记录为未解锁，或记录为待掌握（还没做过，游戏里显示「探索菜肴」）。自动做菜不收这些菜，
 * 要先在「自动探索」探索；待确认的菜照常做，做不了时智能体会跳过并说明。给了 recipe 时，智能体探索不了的菜不算
 * （自由烹饪专属菜超过三格；菜谱列表里的四格菜在它的「探索菜肴」页做，算在内）。
 * 自由烹饪专属菜没有解锁状态，只看图鉴收集（collected）：明确没收集才算没学会；没同步过万象收藏（null）时
 * 照常做，结算画面为准。
 */
export function isUnlearned(info: RecipeStatusInfo | undefined, recipe?: Recipe, collected?: boolean | null): boolean {
  if (recipe && !fitsTray(recipe)) return false;
  if (recipe?.category === 'free') return collected === false;
  return info?.status === 'locked' || (info?.status === 'unlocked' && info.proficiency === 0);
}

/**
 * 能加进「自动探索」的菜：在菜谱列表的分页签里、还没学会、自由烹饪放得下；
 * 或者是自由烹饪专属的菜，图鉴里还没收集（``collected``）
 */
export function explorable(info: RecipeStatusInfo | undefined, recipe: Recipe, collected: boolean | null = false): boolean {
  // 自由烹饪专属菜只认图鉴收集：没同步过万象收藏（null）时不知道收没收集，不探索，免得每次都重做一次
  if (recipe.category === 'free') return fitsTray(recipe) && collected === false;
  return plannable(recipe) && isUnlearned(info, recipe);
}
