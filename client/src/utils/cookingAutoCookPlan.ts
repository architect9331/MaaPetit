/**
 * 工作台「自动做菜」页签的做菜方案。
 *
 * 方案只保存在本机，只在这个页签发起自动做菜时传给智能体；自动流里的
 * 「自动做菜（重构版）」用任务自己的选项，两边互不读取。两边用同一组编辑组件和
 * 下面这些增删改函数，交给智能体的清单和保留数量形状也相同（见 cookingPlanOption.ts）。
 */
import type { CuisineInventory } from '@/services/cuisineRecordService';
import { cookingDetails, cookingItems } from '@/utils/handbookCooking';
import { CUISINE_RECIPES, type CuisineRecipe, type DishCategoryId } from '@/utils/cuisineRecipes';
import type { RecipeStatusInfo } from '@/utils/cuisineRecipeStatus';
import { readPlanOption, readReserveOption } from '@/utils/cookingPlanOption';

export type AutoCookQuality = 'white' | 'blue' | 'purple' | 'gold';
/** 指定食材最高用到几星；3 表示不限 */
export type AutoCookStars = 1 | 2 | 3;
/** 这道菜的目标：照常做，或先到自由烹饪做一份来解锁（游戏还没学会的菜） */
export type AutoCookTarget = 'cook' | 'unlock';

export interface AutoCookPlanEntry {
  recipe: string;
  /** 这道菜做几份；智能体按每轮最多 5 份分轮，最后一轮调成剩下的份数。0 表示做到食材用完 */
  portions: number;
  /** 每个槽位指定的食材（材料 id），null 表示用游戏自动放的 */
  materials: (string | null)[];
  /** 'unlock' 时先解锁，portions 是解锁后再做的份数（0 表示只解锁）；旧方案没有这一项，按 'cook' */
  target?: AutoCookTarget;
}

export interface AutoCookPlan {
  entries: AutoCookPlanEntry[];
  maxQuality: AutoCookQuality;
  maxStars: AutoCookStars;
  /**
   * 每种食材做完后至少留下几个（材料 id → 个数，所有星级合计）。
   * 智能体只在指定了这种食材的槽位遵守；0 表示不保留，留在列表里方便再改
   */
  reserve: Record<string, number>;
  stopWhenFull: boolean;
}

/** 算可用库存时的范围：品质上限、星级上限和每种食材的保留数量 */
export interface StockLimits {
  maxQuality?: AutoCookQuality;
  maxStars?: AutoCookStars;
  reserve?: Readonly<Record<string, number>>;
}

export const AUTO_COOK_PLAN_KEY = 'maapetit-cooking-autocook-plan-v1';
export const AUTO_COOK_QUALITIES: readonly AutoCookQuality[] = ['white', 'blue', 'purple', 'gold'];
export const AUTO_COOK_STARS: readonly AutoCookStars[] = [1, 2, 3];
export const AUTO_COOK_MAX_DISHES = 30;
export const AUTO_COOK_MAX_PORTIONS = 999;
export const AUTO_COOK_MAX_RESERVE = 999;
/** 菜谱列表里有分页签的分类；自由烹饪、奇迹盛宴等菜不在列表里，智能体找不到 */
export const AUTO_COOK_CATEGORIES: readonly DishCategoryId[] = ['simple', 'signature', 'banquet', 'secret'];
/** 一轮最多做的份数（烹饪界面份数条的上限） */
export const PORTIONS_PER_ROUND = 5;

export const DEFAULT_AUTO_COOK_PLAN: AutoCookPlan = {
  entries: [],
  maxQuality: 'blue',
  maxStars: 3,
  reserve: {},
  stopWhenFull: false,
};

const recipeById = new Map(CUISINE_RECIPES.map((recipe) => [recipe.id, recipe]));
const QUALITY_RANK: Record<AutoCookQuality, number> = { white: 0, blue: 1, purple: 2, gold: 3 };

/** 一种食材所有星级合计的库存 */
export function totalStock(inventory: CuisineInventory | null, id: string): number {
  return (inventory?.items[id] ?? []).reduce((sum, count) => sum + count, 0);
}

/**
 * 范围内能用的库存：品质高于上限的食材不算；有星级的食材只算上限以内的星级
 * （库存记录按 1★、2★、3★ 存三个数，没有星级的食材只有一个数）。
 * 只算扫描读到的数量：没读全的格子、不在这次覆盖范围内沿用的旧数量都不算，宁可少估。
 * 设了保留数量时，再扣掉它：不超过「所有星级合计 − 保留数量」，不小于 0。
 */
export function usableStock(inventory: CuisineInventory | null, id: string, limits: StockLimits = {}): number {
  const counts = inventory?.items[id] ?? [];
  const quality = cookingItems[id]?.quality;
  if (limits.maxQuality !== undefined && quality !== undefined && quality > QUALITY_RANK[limits.maxQuality]) return 0;
  const stars = counts.length === 3 ? (limits.maxStars ?? 3) : counts.length;
  const inRange = counts.slice(0, stars).reduce((sum, count) => sum + count, 0);
  const keep = limits.reserve?.[id] ?? 0;
  return keep > 0 ? Math.max(0, Math.min(inRange, totalStock(inventory, id) - keep)) : inRange;
}

export function plannable(recipe: CuisineRecipe): boolean {
  return AUTO_COOK_CATEGORIES.includes(recipe.category);
}

export function clampPortions(value: unknown): number {
  const portions = Math.trunc(Number(value));
  return Number.isFinite(portions) ? Math.min(AUTO_COOK_MAX_PORTIONS, Math.max(0, portions)) : PORTIONS_PER_ROUND;
}

/** 份数分成几轮（每轮最多 5 份）；0 份（做到用完）返回 null */
export function roundsFor(portions: number): number | null {
  return portions > 0 ? Math.ceil(portions / PORTIONS_PER_ROUND) : null;
}

/** 某道菜每个槽位可选的食材（材料 id），来自图鉴的槽位资料 */
export function slotCandidates(recipe: CuisineRecipe): string[][] {
  return (cookingDetails[recipe.name]?.slotItems ?? []).map((slot) => [...new Set(slot)]);
}

/**
 * 指定了食材的菜要做的份数超过可用库存（`stockOf`，范围内、扣掉保留数量后）时，列出不够的食材
 * （同一种食材用在两格要两倍）。智能体开始做这道菜时会按游戏里的实际库存拒绝；
 * 份数填 0 时做到指定食材用完，不算不够。
 */
export function materialShortages(
  entry: AutoCookPlanEntry,
  stockOf: (id: string) => number,
): { id: string; have: number; need: number }[] {
  if (entry.portions <= 0) return [];
  const uses = new Map<string, number>();
  for (const id of entry.materials) if (id) uses.set(id, (uses.get(id) ?? 0) + 1);
  return [...uses]
    .map(([id, count]) => ({ id, have: stockOf(id), need: entry.portions * count }))
    .filter((short) => short.have < short.need);
}

/** 保留数量：只留认识的食材，个数取 0 到 999 的整数 */
export function sanitizeReserve(value: unknown): Record<string, number> {
  const reserve: Record<string, number> = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return reserve;
  for (const [id, raw] of Object.entries(value as Record<string, unknown>)) {
    const count = Math.trunc(Number(raw));
    if (!cookingItems[id] || !Number.isFinite(count)) continue;
    reserve[id] = Math.min(AUTO_COOK_MAX_RESERVE, Math.max(0, count));
  }
  return reserve;
}

function sanitizeMaterials(recipe: CuisineRecipe, value: unknown): (string | null)[] {
  const slots = slotCandidates(recipe);
  const raw = Array.isArray(value) ? value : [];
  return slots.map((candidates, index) => {
    const id = raw[index];
    return typeof id === 'string' && candidates.includes(id) ? id : null;
  });
}

/** 校验从本机读回或外部传入的方案：去掉不认识或找不到的菜、重复的菜和越界的轮数 */
export function sanitizePlan(value: unknown): AutoCookPlan {
  if (!value || typeof value !== 'object') return { ...DEFAULT_AUTO_COOK_PLAN, entries: [] };
  const raw = value as Partial<Record<keyof AutoCookPlan, unknown>>;
  const entries: AutoCookPlanEntry[] = [];
  for (const item of Array.isArray(raw.entries) ? raw.entries : []) {
    if (!item || typeof item !== 'object') continue;
    const fields = item as { recipe?: unknown; portions?: unknown; rounds?: unknown; materials?: unknown; target?: unknown };
    if (typeof fields.recipe !== 'string') continue;
    const found = recipeById.get(fields.recipe);
    if (!found || !plannable(found) || entries.some((entry) => entry.recipe === fields.recipe)) continue;
    // 早期开发版按轮保存，换算成份数（每轮 5 份）
    const portions = fields.portions !== undefined ? fields.portions : Number(fields.rounds ?? 1) * PORTIONS_PER_ROUND;
    entries.push({
      recipe: fields.recipe,
      portions: clampPortions(portions),
      materials: sanitizeMaterials(found, fields.materials),
      target: fields.target === 'unlock' ? 'unlock' : 'cook',
    });
    if (entries.length >= AUTO_COOK_MAX_DISHES) break;
  }
  const maxQuality = AUTO_COOK_QUALITIES.includes(raw.maxQuality as AutoCookQuality)
    ? (raw.maxQuality as AutoCookQuality)
    : DEFAULT_AUTO_COOK_PLAN.maxQuality;
  const maxStars = AUTO_COOK_STARS.includes(raw.maxStars as AutoCookStars)
    ? (raw.maxStars as AutoCookStars)
    : DEFAULT_AUTO_COOK_PLAN.maxStars;
  return { entries, maxQuality, maxStars, reserve: sanitizeReserve(raw.reserve), stopWhenFull: raw.stopWhenFull === true };
}

export function loadAutoCookPlan(): AutoCookPlan {
  try {
    const text = localStorage.getItem(AUTO_COOK_PLAN_KEY);
    return sanitizePlan(text ? JSON.parse(text) : null);
  } catch {
    return sanitizePlan(null);
  }
}

export function saveAutoCookPlan(plan: AutoCookPlan): void {
  try {
    localStorage.setItem(AUTO_COOK_PLAN_KEY, JSON.stringify(plan));
  } catch {
    // 本机存储不可用时只在这次打开期间保留
  }
}

/** 交给智能体的清单条目；先解锁的菜带上 target: 'unlock'，没有这一项时照常做 */
export type AutoCookPlanParam = Pick<AutoCookPlanEntry, 'recipe' | 'portions' | 'materials'> & { target?: 'unlock' };

export function planParam(entries: readonly AutoCookPlanEntry[]): AutoCookPlanParam[] {
  return entries.map(({ recipe, portions, materials, target }) =>
    target === 'unlock' ? { recipe, portions, materials, target } : { recipe, portions, materials },
  );
}

/** 交给智能体的参数（custom_action_param 整体替换，所以每项都要给） */
export function autoCookParams(plan: AutoCookPlan): Record<string, unknown> {
  return {
    plan: planParam(plan.entries),
    max_portions: 0,
    max_quality: plan.maxQuality,
    max_stars: plan.maxStars,
    reserve: Object.fromEntries(Object.entries(plan.reserve).filter(([, count]) => count > 0)),
    auto_max_batch: true,
    stop_when_daily_full: plan.stopWhenFull,
  };
}

/**
 * 按库存记录估算最多能做几份：每份给每个槽位各取一个候选食材。
 * 只算品质和星级范围内、这次读到的、扣掉保留数量后的库存（见 usableStock）；指定了食材的槽位只用那一种。
 * 没有库存记录或没有槽位资料时返回 null。
 *
 * 做 k 份就是每格要 k 个、每种食材最多给出它的库存，这是一个小规模的流量问题。按 Hall 定理，
 * 做得出 k 份当且仅当任取几格，它们能用的食材库存合计都不少于 k × 格数，所以最多能做的份数是
 * 每组槽位「能用的食材库存合计 ÷ 格数」向下取整的最小值。槽位最多 4 格，只有 15 组，
 * 结果是精确的（不会像逐份贪心那样低估几格共用的食材），也不随库存和候选数指数增长。
 * 先去掉库存为 0 的候选，有一格没有可用的食材时直接返回 0。
 */
export function estimateServings(
  recipe: CuisineRecipe,
  inventory: CuisineInventory | null,
  limits: StockLimits = {},
  materials: readonly (string | null)[] = [],
  cap = 999,
): number | null {
  if (!inventory) return null;
  const detail = cookingDetails[recipe.name]?.slotItems;
  if (!detail?.length) return null;
  const stock = new Map<string, number>();
  const usable = (id: string) => {
    let count = stock.get(id);
    if (count === undefined) {
      count = usableStock(inventory, id, limits);
      stock.set(id, count);
    }
    return count;
  };
  const slots = detail.map((candidates, index) => {
    const chosen = materials[index];
    return [...new Set(chosen ? [chosen] : candidates)].filter((id) => usable(id) > 0);
  });
  if (slots.some((slot) => slot.length === 0)) return 0;
  let servings = cap;
  for (let group = 1; group < 1 << slots.length; group += 1) {
    const ids = new Set<string>();
    let size = 0;
    slots.forEach((slot, index) => {
      if (!(group & (1 << index))) return;
      size += 1;
      for (const id of slot) ids.add(id);
    });
    let total = 0;
    for (const id of ids) total += usable(id);
    servings = Math.min(servings, Math.floor(total / size));
  }
  return servings;
}

/** 自由烹饪的托盘最多放几份食材；格数更多的菜智能体不会去解锁（要在菜谱列表里点「探索菜肴」手动解锁） */
export const FREE_COOK_SLOT_LIMIT = 3;

/** 智能体能不能用自由烹饪解锁这道菜：最多 3 格 */
export function unlockable(recipe: CuisineRecipe): boolean {
  return recipe.ingredients.length <= FREE_COOK_SLOT_LIMIT;
}

/**
 * 加进方案时默认先解锁的菜：记录为未解锁，或记录为待掌握（还没做过，游戏里显示「探索菜肴」）。
 * 待确认的菜照常做；做不了时智能体会跳过并说明。给了 recipe 时，自由烹饪放不下的四格菜不算
 * （智能体会跳过它的解锁，默认标上只会白跑一趟）。
 */
export function needsUnlock(info: RecipeStatusInfo | undefined, recipe?: CuisineRecipe): boolean {
  if (recipe && !unlockable(recipe)) return false;
  return info?.status === 'locked' || (info?.status === 'unlocked' && info.proficiency === 0);
}

/** 先解锁的菜默认只解锁（0 份），其余默认一轮 5 份 */
export function defaultPortions(target: AutoCookTarget): number {
  return target === 'unlock' ? 0 : PORTIONS_PER_ROUND;
}

/*
 * 方案里的菜和保留数量的增删改。工作台的 store 和任务选项的编辑器共用：都返回新的值，
 * 加满、重复或越界时原样返回；份数的上下限在这里取，其余的校验交给 sanitizePlan / sanitizeReserve。
 */

export function addPlanEntry(
  entries: readonly AutoCookPlanEntry[],
  recipe: string,
  portions?: number,
  target: AutoCookTarget = 'cook',
): AutoCookPlanEntry[] {
  if (entries.length >= AUTO_COOK_MAX_DISHES || entries.some((entry) => entry.recipe === recipe)) return [...entries];
  return [...entries, { recipe, portions: clampPortions(portions ?? defaultPortions(target)), materials: [], target }];
}

export function removePlanEntry(entries: readonly AutoCookPlanEntry[], recipe: string): AutoCookPlanEntry[] {
  return entries.filter((entry) => entry.recipe !== recipe);
}

export function movePlanEntry(entries: readonly AutoCookPlanEntry[], recipe: string, offset: -1 | 1): AutoCookPlanEntry[] {
  const next = [...entries];
  const from = next.findIndex((entry) => entry.recipe === recipe);
  const to = from + offset;
  if (from < 0 || to < 0 || to >= next.length) return next;
  [next[from], next[to]] = [next[to], next[from]];
  return next;
}

function updateEntry(
  entries: readonly AutoCookPlanEntry[],
  recipe: string,
  change: (entry: AutoCookPlanEntry) => AutoCookPlanEntry,
): AutoCookPlanEntry[] {
  return entries.map((entry) => (entry.recipe === recipe ? change(entry) : entry));
}

export function setPlanPortions(entries: readonly AutoCookPlanEntry[], recipe: string, portions: number): AutoCookPlanEntry[] {
  return updateEntry(entries, recipe, (entry) => ({ ...entry, portions: clampPortions(portions) }));
}

export function setPlanMaterial(
  entries: readonly AutoCookPlanEntry[],
  recipe: string,
  slot: number,
  material: string | null,
): AutoCookPlanEntry[] {
  return updateEntry(entries, recipe, (entry) => {
    const materials = [...entry.materials];
    materials[slot] = material;
    return { ...entry, materials };
  });
}

export function setPlanTarget(entries: readonly AutoCookPlanEntry[], recipe: string, target: AutoCookTarget): AutoCookPlanEntry[] {
  return updateEntry(entries, recipe, (entry) => ({ ...entry, target }));
}

/** 设一种食材的保留数量；null 表示从列表里去掉（个数的取整和上下限交给 sanitizeReserve） */
export function setReserveCount(
  reserve: Readonly<Record<string, number>>,
  material: string,
  count: number | null,
): Record<string, number> {
  const next = { ...reserve };
  if (count === null) delete next[material];
  else next[material] = Number.isFinite(count) ? count : 0;
  return next;
}

/*
 * 自动流任务选项里的清单和保留数量（JSON 文本，形状见 cookingPlanOption.ts）和编辑组件之间的换算。
 * 读的时候按方案的规则去掉认不出的菜和食材；写回的形状和 autoCookParams 交给智能体的一样。
 */

/** 选项里的菜谱清单；不是 JSON 或形状不对时返回 null */
export function planFromOption(value: string): AutoCookPlanEntry[] | null {
  const raw = readPlanOption(value);
  return raw && sanitizePlan({ entries: raw }).entries;
}

/** 选项里的保留数量；不是 JSON 或形状不对时返回 null */
export function reserveFromOption(value: string): Record<string, number> | null {
  const raw = readReserveOption(value);
  return raw && sanitizeReserve(raw);
}

export function planOptionValue(entries: readonly AutoCookPlanEntry[]): string {
  return JSON.stringify(planParam(sanitizePlan({ entries }).entries));
}

/** 和 autoCookParams 的 reserve 一样，只是留着 0：编辑时把个数清空，这一项不会消失 */
export function reserveOptionValue(reserve: Readonly<Record<string, number>>): string {
  return JSON.stringify(sanitizeReserve(reserve));
}
