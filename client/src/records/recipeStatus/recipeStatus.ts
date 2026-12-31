/**
 * 每道菜在当前账号下的状态，分两个维度：
 * - 解锁：未解锁 / 已解锁 / 待确认（工具还不知道）；不在菜谱列表里的菜（奇迹盛宴、什锦菜、
 *   神秘的菜）没有解锁和熟练度，记为不适用。
 * - 熟练度：已解锁的菜在游戏里的档位，入门 / 掌握 / 熟练 / 完美，没记录时为空。
 *
 * 解锁状态的来源依次是：手动或扫描记录；图鉴已收集（做过的菜一定已解锁）；
 * 按烹饪等级解锁的菜由等级推算。库存只用来判断「现在能不能做」，不改变状态。
 */
import type { CookingRecord, ProficiencyLevel } from '@/records/cooking';
import type { Recipe } from '@/catalog/recipes';
import { heldForDish, type Inventory } from '@/records/inventory';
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
  recipe: Recipe,
  record: CookingRecord | null,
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
 * 做一份用掉哪些材料：每个槽位选一种候选，`stockOf` 是每种算有几个，同一种被几个槽位用到时要够数。
 * 候选里 `before` 排在前面的先用。凑不出一份，或这道菜没有槽位候选数据时返回 null。
 */
export function ingredientsFor(
  recipe: Recipe,
  stockOf: (id: string) => number,
  before: (a: string, b: string) => number = () => 0,
): Map<string, number> | null {
  const slots = cookingDetails[recipe.name]?.slotItems ?? [];
  const left = new Map([...new Set(slots.flat())].map((id) => [id, stockOf(id)]));
  // 每格只留有货的候选，候选少的格子先填：有一格完全没货时直接判不够，
  // 不用先把前面几格的组合都试一遍（四格的宴客菜缺最后一格时能省掉上万次回溯）
  const order = slots.map((slot) => [...new Set(slot)].filter((id) => left.get(id)! > 0).sort(before)).sort((a, b) => a.length - b.length);
  if (!order.length || !order[0].length) return null;
  const used: string[] = [];
  const fill = (index: number): boolean => {
    if (index === order.length) return true;
    for (const id of order[index]) {
      const count = left.get(id)!;
      if (count <= 0) continue;
      left.set(id, count - 1);
      used.push(id);
      if (fill(index + 1)) return true;
      used.pop();
      left.set(id, count);
    }
    return false;
  };
  if (!fill(0)) return null;
  const counts = new Map<string, number>();
  for (const id of used) counts.set(id, (counts.get(id) ?? 0) + 1);
  return counts;
}

/**
 * 库存够不够做一份，不管自动做菜的品质和星级范围（那个范围里做得了几份见 estimateServings）。
 * 这次读到的数量就够时返回 true；把没读全的格子和没覆盖到的部分都按可能有货算也不够时返回 false；
 * 介于两者之间（未知可能补上缺口）、没有库存或这道菜没有槽位候选数据时返回 null（无法判断）。
 */
export function hasIngredientsFor(
  recipe: Recipe,
  inventory: Inventory | null,
): boolean | null {
  if (!inventory || !cookingDetails[recipe.name]?.slotItems.length) return null;
  if (ingredientsFor(recipe, (id) => heldForDish(inventory, id).known)) return true;
  return ingredientsFor(recipe, (id) => heldForDish(inventory, id).possible) ? null : false;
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

/** 库存里的食材够做一份；不管解锁状态，未解锁的菜也能看出「只差解锁」 */
export function isCookableNow(_info: RecipeStatusInfo, cookable: boolean | null): boolean {
  return cookable === true;
}
