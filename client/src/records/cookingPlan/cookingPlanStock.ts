/**
 * What the inventory record allows a plan: how many of an ingredient are left to use, how many servings
 * of a dish that makes, which ingredients run short, and how many rounds the portions take.
 * Same rules as the agent. Only counts that were read are used: an unread one is neither 0 nor in stock
 * (see inventory.ts).
 */
import proficiencyPortions from '@resource-data/cuisine_proficiency.json';
import type { ProficiencyLevel } from '@/records/cooking';
import type { Recipe } from '@/catalog/recipes';
import { cookingDetails, cookingItems } from '@/catalog/handbookCooking';
import { isKind } from '@/catalog/ingredientKinds';
import {
  PORTIONS_PER_ROUND,
  UNLIMITED,
  chosenMaterials,
  slotCandidates,
  type AutoCookPlanEntry,
  type SlotMaterials,
} from './cookingAutoCookPlan';
import type { AutoCookQuality, PlanSettings } from './cookingPlanSettings';
import {
  AUTO_COOK_STARS,
  KEEP_ALL,
  NO_STAR_LEVEL,
  entryOf,
  isLegacyReserve,
  keepAt,
  levelAllowed,
  reserveLevels,
  type AutoCookStars,
  type ReserveLevel,
  type ReserveValue,
} from './cookingPlanReserve';
import { countedLevels, type Inventory } from '@/records/inventory';
import { isGroupRef, presetMembers, type GroupMembers } from '@/records/ingredientGroups';

/** 算可用库存时的范围：方案的设置（品质上限、星级上限、单独保留……，没有的不限），以及清单里引用的食材组 */
export interface StockLimits extends Partial<PlanSettings> {
  /** null 是还没读到：选了自定义组的格子能放哪几种，没人知道 */
  groups?: GroupMembers | null;
}

/** 一格可以用的一种食材；maxStars 是食材组给它单独设的星级上限 */
export interface SlotPick {
  id: string;
  maxStars?: AutoCookStars;
}

const QUALITY_RANK: Record<AutoCookQuality, number> = { white: 0, blue: 1, purple: 2, gold: 3 };

/** 一种食材的每个星级：读到几个，还有没有说不准的。没有星级的食材只有一项，算作星级 0 */
function countsByLevel(inventory: Inventory, id: string): { level: ReserveLevel; count: number; settled: boolean }[] {
  const levels = countedLevels(inventory, id);
  return levels.map((counted, index) => ({ ...counted, level: levels.length > 1 ? (index + 1) as ReserveLevel : NO_STAR_LEVEL }));
}

/** 能用的星级都看清了：缺料，或者一个都没有，这时才说得准。已读到的正数不用等它 */
function settledWithin(inventory: Inventory, id: string, value: ReserveValue | undefined, limits: StockLimits): boolean {
  return countsByLevel(inventory, id).every(({ level, settled }) =>
    !levelAllowed(level, value, limits.maxStars) || keepAt(id, level, value, limits.reserve) === KEEP_ALL || settled);
}

function isSettled(inventory: Inventory, pick: SlotPick, limits: StockLimits): boolean {
  const value = pickReserve(pick, limits);
  return value === null || settledWithin(inventory, pick.id, value, limits);
}

/** 一种食材每个星级的数量，只算读到的。说不准有没有的星级不参与估算 */
function levelCounts(inventory: Inventory | null, id: string): [ReserveLevel, number][] {
  if (!inventory) return [];
  return countsByLevel(inventory, id).flatMap(({ level, count, settled }) => (count > 0 || settled ? [[level, count]] : []));
}

/** 一个星级的库存、保留和还能用的 */
export interface ReserveLevelStock {
  level: ReserveLevel;
  have: number;
  keep: number;
  /** 在这种食材能用的星级里 */
  allowed: boolean;
  /** max(0, 库存 − 保留)，不在星级范围里为 0 */
  usable: number;
  /** 能用的星级里，保留比库存多；不在星级范围里的一个都不用，留多少都不算 */
  over: boolean;
}

/** 编辑器一行要显示的：每个星级的情况、还能用几个、品质是否超出范围 */
export interface ReserveStock {
  levels: ReserveLevelStock[];
  /** 读到的是 0、能用的星级又有没看清的，没人知道，是 null */
  usable: number | null;
  /** 品质高于「食材品质范围」：指定了它的槽位一个都用不了 */
  qualityOut: boolean;
}

/**
 * 按库存记录算一种食材还能用几个（和智能体的规则一致）：能用的星级里，每个星级取「库存 − 保留」和 0 中较大的，
 * 再加起来；品质超出范围时是 0。旧格式按原规则：不超过「所有星级合计 − 保留数量」。
 * 只算扫描读到的数量，宁可少估；没有库存记录时返回 null，不估算。
 */
export function reserveStock(
  inventory: Inventory | null,
  id: string,
  value: ReserveValue | undefined,
  limits: StockLimits = {},
): ReserveStock | null {
  if (!inventory || isKind(id)) return null;
  const quality = cookingItems[id]?.quality;
  const qualityOut = limits.maxQuality !== undefined && quality !== undefined && quality > QUALITY_RANK[limits.maxQuality];
  const legacy = isLegacyReserve(value) ? value : 0;
  const levels = levelCounts(inventory, id).map(([level, have]): ReserveLevelStock => {
    const keep = keepAt(id, level, value, limits.reserve);
    const inside = keep !== KEEP_ALL && levelAllowed(level, value, limits.maxStars);
    return { level, have, keep, allowed: inside, usable: inside ? Math.max(0, have - keep) : 0, over: inside && keep > have };
  });
  if (!levels.length) return null;
  let usable = levels.reduce((sum, level) => sum + level.usable, 0);
  if (legacy > 0) usable = Math.max(0, Math.min(usable, levels.reduce((sum, level) => sum + level.have, 0) - legacy));
  if (qualityOut) usable = 0;
  return { levels, usable: usable > 0 || settledWithin(inventory, id, value, limits) ? usable : null, qualityOut };
}

/**
 * 范围内能用的库存：品质高于上限的食材不算；有星级的食材只算能用的星级
 * （库存记录按 1★、2★、3★ 存三个数，没有星级的食材只有一个数）。
 * 只算扫描读到的数量：没读全的格子、不在这次覆盖范围内沿用的旧数量都不算，宁可少估。
 * 设了保留数量时按 reserveStock 的规则扣掉：每个星级不碰保留线（旧格式按所有星级合计）。
 */
export function usableStock(inventory: Inventory | null, id: string, limits: StockLimits = {}): number {
  return reserveStock(inventory, id, limits.reserve?.[id], limits)?.usable ?? 0;
}

/** 能用的数量按星级分开；没有星级的食材、按所有星级合计的旧格式保留数量，都记在 0 下。和智能体答得一样，见 tests/fixtures/stock_cases.json */
export type LevelStock = readonly (readonly [level: ReserveLevel, count: number])[];

/**
 * 一格里每个星级能用几个：食材组给这种食材设了星级上限时，和保留数量里设的星级范围两边都要满足，
 * 不再看「默认可用星级」；旧格式的保留数量不分星级，没法再限，算没有（智能体也不用它）。
 */
function pickReserve({ id, maxStars }: SlotPick, limits: StockLimits): ReserveValue | null | undefined {
  const own = limits.reserve?.[id];
  if (maxStars === undefined || reserveLevels(id)[0] === NO_STAR_LEVEL) return own;
  if (own !== undefined && isLegacyReserve(own) && own > 0) return null;
  const entry = entryOf(own);
  const stars = AUTO_COOK_STARS.filter((level) => level <= maxStars && (!entry.stars?.length || entry.stars.includes(level)));
  return stars.length ? { stars, keep: entry.keep } : null;
}

export function pickLevels(inventory: Inventory | null, pick: SlotPick, limits: StockLimits = {}): LevelStock {
  const own = pickReserve(pick, limits);
  if (own === null) return [];
  const stock = reserveStock(inventory, pick.id, own, limits);
  if (!stock || stock.qualityOut) return [];
  if (own !== undefined && isLegacyReserve(own) && own > 0 && !stock.levels.some(({ keep }) => keep)) return [[NO_STAR_LEVEL, stock.usable ?? 0]];
  // 旧格式的合计保留和「全部鱼」的按星级保留同时在时，合计能用的比各星级加起来少：先算星级低的
  let left = stock.usable ?? 0;
  return stock.levels.map(({ level, usable }) => {
    const count = Math.min(usable, left);
    left -= count;
    return [level, count] as const;
  });
}

const sumLevels = (stock: LevelStock): number => stock.reduce((sum, [, count]) => sum + count, 0);

/** 一格里能用几个（pickLevels 各星级相加） */
export function pickStock(inventory: Inventory | null, pick: SlotPick, limits: StockLimits = {}): number {
  return sumLevels(pickLevels(inventory, pick, limits));
}

/** 这几种合起来能用几个；读到的是 0、又有没看清的，没人知道，是 null */
export function usableCount(inventory: Inventory | null, picks: readonly SlotPick[], limits: StockLimits = {}): number | null {
  if (!inventory) return null;
  const count = picks.reduce((sum, pick) => sum + pickStock(inventory, pick, limits), 0);
  return count > 0 || picks.every((pick) => isSettled(inventory, pick, limits)) ? count : null;
}

/** 选了还没读到的食材组。和选的组删掉了是两回事：那时由游戏自动放，这时说不准 */
const hasUnreadGroup = (value: SlotMaterials | undefined, groups: GroupMembers | null | undefined): boolean =>
  groups === null && chosenMaterials(value).some((item) => isGroupRef(item) && !presetMembers.has(item));

/**
 * 一格选的食材展开成具体的几种：食材组换成能放进这一格的成员，同一种出现几次时按放得最宽的星级上限。
 * 没选，或选的都用不了（组删掉了、成员都放不进去）时返回 null，由游戏自动放。
 */
export function resolveSlot(
  value: SlotMaterials | undefined,
  candidates: readonly string[],
  groups?: GroupMembers | null,
): SlotPick[] | null {
  const picks = new Map<string, AutoCookStars | undefined>();
  const add = (id: string, maxStars?: AutoCookStars) => {
    if (!candidates.includes(id)) return;
    const known = picks.get(id);
    picks.set(id, picks.has(id) ? (known && maxStars ? (Math.max(known, maxStars) as AutoCookStars) : undefined) : maxStars);
  };
  for (const item of chosenMaterials(value)) {
    if (isGroupRef(item)) for (const member of (groups ?? presetMembers).get(item) ?? []) add(member.id, member.max_stars);
    else add(item);
  }
  return picks.size ? [...picks].map(([id, maxStars]) => (maxStars ? { id, maxStars } : { id })) : null;
}

/** 份数分成几轮（每轮最多 5 份）；0 份为 0 轮，做到用完返回 null */
export function roundsFor(portions: number): number | null {
  return portions === UNLIMITED ? null : Math.ceil(portions / PORTIONS_PER_ROUND);
}

/** 熟练度到「掌握」（2）才有数量条，之前一轮只做 1 份 */
const BATCH_PROFICIENCY = 2;

/** 做几轮，以及这个数有多准：正好、最多，还是大约 */
export interface RoundCount {
  rounds: number;
  bound: 'exact' | 'most' | 'about';
}

/**
 * 这道菜的份数分成几轮，做到用完返回 null。自由烹饪专属的菜没有数量条，一次做一份。
 * 记录里还没到「掌握」的菜先一份一份做，能批量后每轮最多 5 份。记录里没有已经做成了几份，按从头做起算：
 * 掌握所需份数以内是最多要做的轮数；再多就只是大约，做成奇怪的料理或奇迹盛宴的那份不算熟练度，会晚一点才能批量。
 * 还不知道熟练度的菜也这样算：写成「1 轮」的话，还不能批量时就估少了。
 */
export function recipeRounds(
  recipe: Recipe,
  portions: number,
  proficiency: ProficiencyLevel | null = null,
): RoundCount | null {
  if (portions === UNLIMITED) return null;
  if (recipe.category === 'free') return { rounds: portions, bound: 'exact' };
  if ((proficiency !== null && proficiency >= BATCH_PROFICIENCY) || portions <= 1) {
    return { rounds: roundsFor(portions) ?? 0, bound: 'exact' };
  }
  const threshold = proficiencyPortions[recipe.quality];
  if (threshold == null) return { rounds: portions, bound: 'about' };
  const single = Math.min(portions, threshold);
  const rounds = single + Math.ceil((portions - single) / PORTIONS_PER_ROUND);
  return { rounds, bound: portions > threshold ? 'about' : 'most' };
}

/** 不够的食材：几格合起来能用 have 个，要 need 个 */
export interface MaterialShortage {
  ids: string[];
  have: number;
  need: number;
  /** 只有星级上限在这以内的格子不够 */
  maxStars?: AutoCookStars;
}

/**
 * 指定了食材的菜要做的份数超过可用库存（`stockOf`，范围内、扣掉保留数量后，按星级分开）时，列出不够的食材
 * （同一种食材用在两格要两倍；两格的星级上限不同时，限得紧的那一格也要够，`maxStars` 是不够的几格里最宽的上限）。
 * 提示库存允许的最大份数，保留用户填写的目标份数。
 * 跳过和做到用完都没有需要满足的目标份数。
 * 选了几种的格子按这几种的合计算；几格选的有重叠时，要合起来也够（和 estimateServings 同一个道理），
 * 只报格数最少的那一组。已经单独报了不够的一种食材，和不用它的格子合起来当然也不够，不再报一次。
 * `picks` 是每格展开后的食材（见 resolveSlot），清单里没有食材组时可以不给。
 */
export function materialShortages(
  entry: AutoCookPlanEntry,
  stockOf: (pick: SlotPick) => LevelStock,
  picks: readonly (readonly SlotPick[])[] = entry.materials.map((value) => chosenMaterials(value).map((id) => ({ id }))),
): MaterialShortage[] {
  if (entry.portions <= 0) return [];
  const slots = picks.filter((slot) => slot.length > 0);
  const shortOf = (subset: readonly (readonly SlotPick[])[]): MaterialShortage | null => {
    const have = pooledStock(subset, stockOf);
    const need = entry.portions * subset.length;
    return have < need ? { ids: [...new Set(subset.flat().map(({ id }) => id))], have, need } : null;
  };
  const single = new Map<string, SlotPick[][]>();
  for (const slot of slots) if (slot.length === 1) single.set(slot[0].id, [...(single.get(slot[0].id) ?? []), [slot[0]]]);
  const short = [...single.values()].flatMap((same) => {
    // 差得最多的那几格：星级上限都一样时就是全部
    let worst: MaterialShortage | null = null;
    for (const subset of subsetsOf(same)) {
      const found = shortOf(subset);
      if (!found || (worst && found.need - found.have < worst.need - worst.have)) continue;
      const caps = subset.map(([pick]) => pick.maxStars);
      worst = caps.every((stars) => stars !== undefined) ? { ...found, maxStars: Math.max(...caps) as AutoCookStars } : found;
    }
    return worst ? [worst] : [];
  });
  const subsets = subsetsOf(slots)
    .filter((subset) => subset.some((slot) => slot.length > 1))
    .filter((subset) => !short.some(({ ids: [id] }) => subset.flat().some((pick) => pick.id === id)
      && subset.every((slot) => slot.length === 1 || !slot.some((pick) => pick.id === id))))
    .sort((a, b) => a.length - b.length);
  for (const subset of subsets) {
    const found = shortOf(subset);
    if (found) return [...short, found];
  }
  return short;
}

/** 清单里的这道菜，指定的食材有哪些肯定不够（`materialShortages`）。有没看清的那一格不说 */
export function sureShortages(recipe: Recipe, entry: AutoCookPlanEntry, inventory: Inventory | null, limits: StockLimits): MaterialShortage[] {
  if (!inventory) return [];
  const picks = slotCandidates(recipe).map((candidates, slot) => resolveSlot(entry.materials[slot], candidates, limits.groups) ?? []);
  return materialShortages(entry, (pick) => pickLevels(inventory, pick, limits), picks.filter((slot) => slot.every((pick) => isSettled(inventory, pick, limits))));
}

/** 几格的所有非空组合，格数少的不一定在前 */
function subsetsOf<T>(slots: readonly T[]): T[][] {
  return Array.from({ length: (1 << slots.length) - 1 }, (_, index) => slots.filter((_slot, at) => (index + 1) & (1 << at)));
}

/** 几格合起来能用几个：按食材和星级去重，同一种在两格的星级上限不同时，共用的星级只算一次 */
function pooledStock(slots: readonly (readonly SlotPick[])[], stockOf: (pick: SlotPick) => LevelStock): number {
  const stock = new Map<string, number>();
  for (const pick of slots.flat()) for (const [level, count] of stockOf(pick)) stock.set(`${pick.id}:${level}`, count);
  return [...stock.values()].reduce((sum, count) => sum + count, 0);
}

/**
 * 按库存记录估算最多能做几份：每份给每个槽位各取一个候选食材。
 * 只算品质和星级范围内、这次读到的、扣掉保留数量后的库存（见 usableStock：每种食材按它自己的星级范围，
 * 每个星级不碰保留线）；指定了食材的槽位只用选的那几种。
 * 没有库存记录、没有槽位资料，或者选的食材组还没读到时返回 null。
 *
 * 做 k 份就是每格要 k 个、每种食材最多给出它的库存，这是一个小规模的流量问题。按 Hall 定理，
 * 做得出 k 份当且仅当任取几格，它们能用的食材库存合计都不少于 k × 格数，所以最多能做的份数是
 * 每组槽位「能用的食材库存合计 ÷ 格数」向下取整的最小值。槽位最多 4 格，只有 15 组，
 * 结果是精确的（不会像逐份贪心那样低估几格共用的食材），也不随库存和候选数指数增长。
 * 部分盘点时只用已读数估算；若做不出一份且瓶颈可能来自未读材料，则不显示估算。
 */
export function estimateServings(
  recipe: Recipe,
  inventory: Inventory | null,
  limits: StockLimits = {},
  materials: readonly SlotMaterials[] = [],
  cap = 999,
  bound: 'known' | 'possible' = 'known',
): number | null {
  if (!inventory) return null;
  const detail = cookingDetails[recipe.name]?.slotItems;
  if (!detail?.length || materials.some((value) => hasUnreadGroup(value, limits.groups))) return null;
  const stock = new Map<string, LevelStock>();
  const usable = (pick: SlotPick) => {
    const key = `${pick.id}:${pick.maxStars ?? ''}`;
    let levels = stock.get(key);
    if (levels === undefined) {
      levels = pickLevels(inventory, pick, limits);
      stock.set(key, levels);
    }
    return levels;
  };
  const missing = new Set<SlotPick[]>();
  const slots = detail.map((candidates, index) => {
    const picks = resolveSlot(materials[index], candidates, limits.groups)
      ?? [...new Set(candidates)].map((id): SlotPick => ({ id }));
    const available = picks.filter((pick) => sumLevels(usable(pick)) > 0);
    if (picks.some((pick) => !isSettled(inventory, pick, limits))) missing.add(available);
    return available;
  });
  let servings = cap;
  for (const subset of subsetsOf(slots)) {
    const incomplete = subset.some((slot) => missing.has(slot));
    if (incomplete && bound === 'possible') continue;
    const have = pooledStock(subset, usable);
    if (have < subset.length && !incomplete) return 0;
    servings = Math.min(servings, Math.floor(have / subset.length));
  }
  return servings === 0 && missing.size > 0 ? null : servings;
}
