/**
 * Which dishes the recipe list shows, and in what order: by what they are like, by how far the player is with them, and by what 自动探索 can take.
 * Only the pages ask this module, so a condition here can ask any other, the plan of 自动做菜 as well.
 */
import {
  filterRecipes,
  type BuffFamilyId,
  type CookingApplianceId,
  type Recipe,
  type DishCategoryId,
  type DishQuality,
} from '@/catalog/recipes';
import { matchesNeighborGift } from '@/catalog/cookingNeighborGifts';
import { cookingDetails, recipeUsesItem } from '@/catalog/handbookCooking';
import { EMPTY_NEIGHBOR_GIFT_FILTER } from '@/catalog/neighborGifts';
import { sortRecipes, type RecipeSortMode } from '@/catalog/recipeValue';
import { explorable } from '@/records/cookingPlan';
import type { ProficiencyLevel } from '@/records/cooking';
import { isCookableNow, uncookedReason, type RecipeStatuses, type RecipeStatusInfo, type UnlockStatus } from '@/records/recipeStatus';

/** 熟练度筛选项：四个档位，或「已解锁但没记录熟练度」 */
export type ProficiencyFilter = ProficiencyLevel | 'none';

export interface StatusFilters {
  /** 空数组表示不限 */
  unlock: UnlockStatus[];
  /** 空数组表示不限；选了任一项时只看已解锁的菜 */
  proficiency: ProficiencyFilter[];
  /** 只看库存够做的菜（只看食材；和「未解锁」一起用可以找只差解锁的菜） */
  cookableOnly: boolean;
  /** 只看图鉴还没收集的菜 */
  uncollectedOnly: boolean;
  /** 只看未烹饪的菜（待掌握或图鉴黑白，见 uncookedReason） */
  uncookedOnly: boolean;
}

export const EMPTY_STATUS_FILTERS: StatusFilters = {
  unlock: [],
  proficiency: [],
  cookableOnly: false,
  uncollectedOnly: false,
  uncookedOnly: false,
};

export function proficiencyKey(info: RecipeStatusInfo): ProficiencyFilter | null {
  if (info.status !== 'unlocked') return null;
  return info.proficiency ?? 'none';
}

export function matchesStatusFilters(
  filters: StatusFilters,
  info: RecipeStatusInfo,
  cookable: boolean | null,
  collected: boolean,
  /** 本机有没有图鉴数据，只影响「未烹饪」 */
  albumKnown = false,
): boolean {
  if (filters.unlock.length > 0 && !filters.unlock.includes(info.status)) return false;
  if (filters.proficiency.length > 0) {
    const key = proficiencyKey(info);
    if (key === null || !filters.proficiency.includes(key)) return false;
  }
  if (filters.cookableOnly && !isCookableNow(info, cookable)) return false;
  if (filters.uncollectedOnly && collected) return false;
  if (filters.uncookedOnly && uncookedReason(info, collected, albumKnown) === null) return false;
  return true;
}

/** 解锁等级筛选项：按烹饪能力等级解锁的菜用等级数字，其余（友邻、任务、自由烹饪等）归为 other */
export type UnlockLevelKey = number | 'other';

export function unlockLevelKey(recipe: Recipe): UnlockLevelKey {
  const detail = cookingDetails[recipe.name];
  return detail?.unlockKind === 'level' && detail.level != null ? detail.level : 'other';
}

/**
 * Nothing set. A condition is a line here and a line in `matchingRecipes`; resetting it, the number on
 * the 「筛选」 button and the number on its chip follow from the two.
 */
export const NO_FILTERS = {
  ...EMPTY_STATUS_FILTERS,
  query: '',
  /** Only dishes that can use this ingredient, picked in a dish's detail */
  itemId: null as string | null,
  category: 'all' as DishCategoryId | 'all',
  appliance: 'all' as CookingApplianceId | 'all',
  quality: 'all' as DishQuality | 'all',
  buffFamily: 'all' as BuffFamilyId | 'all',
  zeroRareOnly: false,
  /** Only dishes 自动探索 can take */
  exploreOnly: false,
  /** Empty: any level */
  levels: [] as UnlockLevelKey[],
  neighborGift: EMPTY_NEIGHBOR_GIFT_FILTER,
  sortBy: 'default' as RecipeSortMode,
};
export type RecipeFilters = typeof NO_FILTERS;

export function matchingRecipes(filters: RecipeFilters, statuses: RecipeStatuses): Recipe[] {
  const { owned, collected } = statuses;
  // As long as the cooking record is not known, what goes by it leaves nothing out
  const byStatus = owned ? filters : { ...EMPTY_STATUS_FILTERS, cookableOnly: filters.cookableOnly };
  const matches = (recipe: Recipe) => {
    const { info, cookable } = statuses.of(recipe.id);
    return [
      matchesStatusFilters(byStatus, info, cookable, Boolean(owned?.has(recipe.id)), collected !== null),
      filters.levels.length === 0 || filters.levels.includes(unlockLevelKey(recipe)),
      matchesNeighborGift(filters.neighborGift, recipe),
      !filters.exploreOnly || !owned || explorable(info, recipe, collected ? collected.has(recipe.id) : null),
      !filters.itemId || recipeUsesItem(recipe, filters.itemId),
    ].every(Boolean);
  };
  return sortRecipes(filterRecipes(filters).filter(matches), filters.sortBy);
}

/** The number on a chip: how many dishes are left with nothing but its condition set */
export function countMatching(condition: Partial<RecipeFilters>, statuses: RecipeStatuses): number {
  return matchingRecipes({ ...NO_FILTERS, ...condition }, statuses).length;
}
