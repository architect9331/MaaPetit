/**
 * 每道菜在当前账号下的状态，分两个维度：
 * - 解锁：未解锁 / 已解锁 / 待确认（工具还不知道）；不在菜谱列表里的菜（奇迹盛宴、什锦菜、
 *   神秘的菜）没有解锁和熟练度，记为不适用。
 * - 熟练度：已解锁的菜在游戏里的档位，入门 / 掌握 / 熟练 / 完美，没记录时为空。
 *
 * 解锁状态的来源依次是：手动或扫描记录；图鉴已收集（做过的菜一定已解锁）；
 * 按烹饪等级解锁的菜由等级推算。库存只用来判断「现在能不能做」，不改变状态。
 */
import type {
  CuisineInventory,
  CuisineRecord,
  ProficiencyLevel,
} from './cuisineRecordService';
import type { CuisineRecipe } from '@/catalog/cuisineRecipes';
import { knownTotal, possibleTotal } from './cuisineInventory';
import { cookingDetails } from '@/catalog/handbookCooking';

export type UnlockStatus = 'locked' | 'unlocked' | 'unknown' | 'na';
/** 状态依据：记录（手动/扫描）、图鉴推算、等级推算、无从判断、这类菜没有解锁和熟练度 */
export type StatusBasis = 'record' | 'album' | 'level' | 'none' | 'kind';

/**
 * 不在菜谱列表里的菜：奇迹盛宴是做菜时随机触发的，什锦菜和神秘的菜在自由烹饪里得到，
 * 都没有解锁和熟练度。
 */
export const NO_STATUS_CATEGORIES: ReadonlySet<string> = new Set(['miracle', 'free', 'mysterious']);

export interface RecipeStatusInfo {
  status: UnlockStatus;
  proficiency: ProficiencyLevel | null;
  basis: StatusBasis;
  /** 按等级解锁的菜所需的烹饪等级 */
  unlockLevel: number | null;
}

export const PROFICIENCY_LEVELS: readonly ProficiencyLevel[] = [0, 1, 2, 3, 4];

export function isInferred(info: RecipeStatusInfo): boolean {
  return info.basis === 'album' || info.basis === 'level';
}

export function getRecipeStatus(
  recipe: CuisineRecipe,
  record: CuisineRecord | null,
  collected = false,
): RecipeStatusInfo {
  if (NO_STATUS_CATEGORIES.has(recipe.category)) {
    return { status: 'na', proficiency: null, basis: 'kind', unlockLevel: null };
  }
  const detail = cookingDetails[recipe.name];
  const unlockLevel = detail?.unlockKind === 'level' ? detail.level : null;
  const entry = record?.recipes[recipe.id];
  if (entry) {
    return {
      status: entry.state,
      proficiency: entry.state === 'unlocked' ? entry.proficiency : null,
      basis: 'record',
      unlockLevel,
    };
  }
  if (collected) {
    return { status: 'unlocked', proficiency: null, basis: 'album', unlockLevel };
  }
  const level = record?.cooking_level ?? null;
  if (unlockLevel !== null && level !== null) {
    return { status: unlockLevel <= level ? 'unlocked' : 'locked', proficiency: null, basis: 'level', unlockLevel };
  }
  return { status: 'unknown', proficiency: null, basis: 'none', unlockLevel };
}

/**
 * 库存够不够做一份：每个槽位选一种候选材料，同一种材料被几个槽位用到时要有足够数量。
 * 这次读到的数量就够时返回 true；把没读全的格子和没覆盖到的部分都按可能有货算也不够时返回 false；
 * 介于两者之间（未知可能补上缺口）、没有库存或这道菜没有槽位候选数据时返回 null（无法判断）。
 */
export function canCookFromInventory(
  recipe: CuisineRecipe,
  inventory: CuisineInventory | null,
): boolean | null {
  if (!inventory) return null;
  const slots = cookingDetails[recipe.name]?.slotItems;
  if (!slots?.length) return null;
  const ids = [...new Set(slots.flat())];
  const canFill = (stock: Map<string, number>): boolean => {
    // 每格只留有货的候选，候选少的格子先填：有一格完全没货时直接判不够，
    // 不用先把前面几格的组合都试一遍（四格的宴客菜缺最后一格时能省掉上万次回溯）
    const order = slots
      .map((slot) => [...new Set(slot)].filter((id) => (stock.get(id) ?? 0) > 0))
      .sort((a, b) => a.length - b.length);
    if (order.some((candidates) => candidates.length === 0)) return false;
    const fill = (index: number): boolean => {
      if (index === order.length) return true;
      for (const id of order[index]) {
        const left = stock.get(id) ?? 0;
        if (left <= 0) continue;
        stock.set(id, left - 1);
        const done = fill(index + 1);
        stock.set(id, left);
        if (done) return true;
      }
      return false;
    };
    return fill(0);
  };
  if (canFill(new Map(ids.map((id) => [id, knownTotal(inventory, id)])))) return true;
  if (!canFill(new Map(ids.map((id) => [id, possibleTotal(inventory, id)])))) return false;
  return null;
}

/**
 * 「未烹饪」的依据：熟练度是待掌握（pending）、图鉴里是黑白的（album），或两者都是（both）。
 * 不烹饪也能得到菜（图鉴会变彩色），待掌握也只覆盖已解锁的菜，所以两者都只是真正未烹饪的子集，
 * 取并集后仍是子集，可能有极少数漏掉的。
 */
export type UncookedReason = 'pending' | 'album' | 'both';

/**
 * 判断一道菜是不是「未烹饪」。`albumKnown` 表示本机有没有图鉴数据：从没同步或勾选过图鉴时，
 * 图鉴那一半不参与，只看待掌握，不会把所有菜都当成未烹饪。
 * 不适用的菜（奇迹盛宴、什锦菜、神秘的菜）和未解锁的菜没有熟练度，只按图鉴判断。
 */
export function uncookedReason(
  info: RecipeStatusInfo,
  collected: boolean,
  albumKnown: boolean,
): UncookedReason | null {
  const pending = info.status === 'unlocked' && info.proficiency === 0;
  const album = albumKnown && !collected;
  if (pending && album) return 'both';
  if (pending) return 'pending';
  if (album) return 'album';
  return null;
}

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

export function hasStatusFilters(filters: StatusFilters): boolean {
  return (
    filters.unlock.length > 0 ||
    filters.proficiency.length > 0 ||
    filters.cookableOnly ||
    filters.uncollectedOnly ||
    filters.uncookedOnly
  );
}

/** 库存里的食材够做一份；不管解锁状态，未解锁的菜也能看出「只差解锁」 */
export function isCookableNow(_info: RecipeStatusInfo, cookable: boolean | null): boolean {
  return cookable === true;
}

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

export function unlockLevelKey(recipe: CuisineRecipe): UnlockLevelKey {
  const detail = cookingDetails[recipe.name];
  return detail?.unlockKind === 'level' && detail.level != null ? detail.level : 'other';
}
