/**
 * 背包里的物品（「扫描背包」的结果），图鉴卡片和筛选用。
 *
 * 存在同一账号的背包文件里（`services/backpackService.ts`）。每次扫描整份替换扫到的那几个页签；没认准的格子不存，
 * 只记个数。食材单独放：不管从哪个页签扫到，都记进料理「库存」用的那一份，不在页签里再记一次。
 */
import type { CuisineInventory } from '@/services/cuisineRecordService';
import type { BackpackScan, BackpackScans, BackpackSections, ScannedIngredients } from '@/services/backpackService';
import { livingIdResolver, type BagCollection } from './albumProgress';
import { stockLevels, starSlots, unresolvedStacks } from './cuisineInventory';
import { getMaterialById, MATERIAL_PRICES } from './materialPrices';
import { neighborVersionId } from './neighborVersion';

/** 游戏背包的六个页签，按游戏里的顺序；名字和 agent 的 next/l2/backpack.py 一致 */
export const BAG_SECTIONS = ['consumables', 'planting', 'creatures', 'clothing', 'furniture', 'others'] as const;
export type BagSectionId = (typeof BAG_SECTIONS)[number];

/**
 * agent 报告里的一个页签（cache/bag-scan.json，next/l4/bag_scan.py）；`count` 为 null：认出了物品，没看清数量。
 * 家具和服装只有图鉴名，其他页签带游戏的物品 `id`；没有 `id` 的是说明上读到了名字、但我们的名单里没有的物品。
 * 生物另有星级 `stars`，0 是没看清；服装里 `neighbor` 是友邻版，没有这一项的是玩家自己穿的。
 */
export interface BagTabResult {
  cells: number;
  unknown: number;
  items: { id?: number | null; name: string; count: number | null; stars?: number; neighbor?: boolean }[];
}
export type BagResults = Partial<Record<BagSectionId, BagTabResult>>;

/** 一类物品现在知道的件数 */
export interface BagShelf {
  /** 扫描时间，毫秒 */
  at: number;
  /** 没认准的格数 */
  unknown: number;
  /** 物品 id → 件数；null 是在背包里但没看清数量 */
  counts: Readonly<Record<string, number | null>>;
  /** 这次没看到、但不能断定用完了的物品：沿用之前的件数，`at` 是其中最早的扫描时间 */
  carried?: { at: number; counts: Readonly<Record<string, number | null>> };
  /** 扫描后手动改过的物品 id → 改的时间，毫秒；没有件数的是手动拿掉的 */
  edited?: Readonly<Record<string, number>>;
  /** 从没扫描过，只有手动填的：没写到的不代表没有 */
  manual?: true;
}
/** `ingredients` 是料理「库存」里的食材，不管哪个页签扫到的 */
export type BagShelves = Partial<Record<BagSectionId | 'ingredients', BagShelf>>;

/** 一件物品的件数和它是什么时候读到的；`old` 是沿用的旧数 */
export interface BagEntry {
  count: number | null;
  at: number;
  old: boolean;
  /** 手动填的，不是扫描读到的 */
  edited?: true;
}

const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;
const isCells = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const isStars = (value: unknown): boolean => value === undefined || (isCells(value) && value <= 3);
const isId = (value: unknown): boolean => value === undefined || value === null || isCount(value);

function validTab(value: unknown): value is BagTabResult {
  const tab = value as BagTabResult | null | undefined;
  return typeof tab === 'object' && tab !== null && isCells(tab.cells) && isCells(tab.unknown) && Array.isArray(tab.items)
    && tab.cells === tab.items.length + tab.unknown  // 每一格要么认出来了，要么没认准
    && tab.items.every((item) => typeof item?.name === 'string' && isId(item.id) && isStars(item.stars)
      && (item.neighbor === undefined || typeof item.neighbor === 'boolean')
      && (item.count === null || isCount(item.count)));
}

/** 能看全这种材料的页签：鱼、海岸生物和虫在「生物」，其余都在「种植及材料」（一部分在「消耗品」里又显示一遍） */
type MaterialTab = 'creatures' | 'planting';
const CREATURE_CATEGORIES: ReadonlySet<string | undefined> = new Set(['aquatic', 'coastal', 'terrestrial']);
const materialTab = (category: string | undefined): MaterialTab => (CREATURE_CATEGORIES.has(category) ? 'creatures' : 'planting');

/** 能做菜的材料，它们的数量在料理「库存」里 */
const INGREDIENT_TABS: ReadonlyMap<string, MaterialTab> = new Map(
  MATERIAL_PRICES.filter(({ cookingTags }) => cookingTags?.length).map(({ id, category }) => [String(id), materialTab(category)]),
);

/** 一种材料的数量记在背包的哪一份里 */
export function materialShelf(id: string): MaterialTab | 'ingredients' {
  return INGREDIENT_TABS.has(id) ? 'ingredients' : materialTab(getMaterialById(Number(id))?.category);
}

/** 一种食材在一个页签里的格子：读到的各星级数量，和没读全的格子 */
interface Stock {
  counts: number[];
  read: boolean;
  unresolved: ScannedIngredients['unresolved'];
}

function addStack(stocks: Map<string, Stock>, id: string, count: number | null, stars: number): void {
  const levels = starSlots(id);
  const stock = stocks.get(id) ?? { counts: Array<number>(levels).fill(0), read: false, unresolved: [] };
  stocks.set(id, stock);
  if (count === null || (levels > 1 && !stars)) {
    stock.unresolved.push({ material: id, rank: getMaterialById(Number(id))?.quality ?? null, stars: levels > 1 ? stars : 0, count });
    return;
  }
  stock.counts[levels > 1 ? stars - 1 : 0] += count;
  stock.read = true;
}

function mergeIngredients(tabs: ReadonlyMap<BagSectionId, Map<string, Stock>>, sections: BackpackScans): ScannedIngredients {
  const found: ScannedIngredients = { items: {}, unresolved: [], gone: [], doubtful: [], full: false };
  const complete = (tab: MaterialTab) => sections[tab]?.unknown === 0;
  for (const [id, tab] of INGREDIENT_TABS) {
    // 同一份库存可能在两个页签里都有，只算一次：先看能看全的那一页，那里没读全就看另一页
    const seen = [tabs.get(tab)?.get(id), ...[...tabs.values()].map((stocks) => stocks.get(id))].filter((stock) => stock !== undefined);
    const stock = seen.find(({ unresolved }) => !unresolved.length) ?? seen[0];
    if (stock) {
      if (stock.read) found.items[id] = stock.counts;
      found.unresolved.push(...stock.unresolved);
    } else if (complete(tab)) found.gone.push(id);
    if (sections[tab] && !complete(tab)) found.doubtful.push(id);
  }
  found.full = complete('creatures') && complete('planting');
  return found;
}

/**
 * 把报告换成物品 id。图鉴里没有的家具和服装按没认准算；名单里没有的其他物品没有 id，存不了，但不算没认准。
 * 报告格式不对时返回 null。先调用 `loadLivingCatalogs`
 */
export function countBag(results: BagResults | null | undefined): { sections: BackpackScans; ingredients: ScannedIngredients } | null {
  const sections: BackpackScans = {};
  const stocks = new Map<BagSectionId, Map<string, Stock>>();
  for (const section of BAG_SECTIONS) {
    const tab = results?.[section];
    if (tab === undefined) continue;
    if (!validTab(tab)) return null;
    const nameId = section === 'furniture' || section === 'clothing' ? livingIdResolver(section) : null;
    const items: BackpackScan['items'] = {};
    const ingredients = new Map<string, Stock>();
    let unknown = tab.unknown;
    for (const { id: gameId, name, count, stars = 0, neighbor } of tab.items) {
      if (!nameId && !gameId) continue;
      const own = nameId ? nameId(name) : String(gameId);
      const id = own !== null && neighbor ? neighborVersionId(own) : own;
      if (id === null) unknown++;
      else if (INGREDIENT_TABS.has(id)) addStack(ingredients, id, count, stars);
      // 同一件占了几格时加起来；有一格没看清，总数就不知道
      else if (!(id in items)) items[id] = count;
      else items[id] = items[id] === null || count === null ? null : items[id] + count;
    }
    sections[section] = { items, unknown };
    stocks.set(section, ingredients);
  }
  return stocks.size ? { sections, ingredients: mergeIngredients(stocks, sections) } : null;
}

/** 背包里有、图鉴里记收集的物品 id，按图鉴分；没看清件数的也算有。友邻版的编号图鉴里没有，不会把普通款标成已收集。能做菜的鱼和海岸生物在食材那一份里 */
export function collectedInBag({ sections, ingredients }: { sections: BackpackScans; ingredients: ScannedIngredients }): [BagCollection, string[]][] {
  const idsOf = (section: BagSectionId) => Object.keys(sections[section]?.items ?? {});
  const eaten = [...Object.keys(ingredients.items), ...ingredients.unresolved.map(({ material }) => material)];
  const found: [BagCollection, string[]][] = [
    ['creature', [...idsOf('creatures'), ...eaten]],
    ['furniture', idsOf('furniture')],
    ['clothing', idsOf('clothing')],
  ];
  return found.filter(([, ids]) => ids.length);
}

/** 食材库存换成和页签一样的样子：各星级加起来，有一格没读清就不知道总数 */
function ingredientShelf(inventory: CuisineInventory): BagShelf {
  const counts: Record<string, number | null> = {};
  const carried: Record<string, number> = {};
  const edited: Record<string, number> = {};
  const at = Date.parse(inventory.updated_at ?? '');
  for (const [id, levels] of stockLevels(inventory)) {
    const sum = levels.counts.reduce((total, count) => total + count, 0);
    const old = levels.carried.reduce((total, count) => total + count, 0);
    if (levels.unknownStars || levels.unknown.some(Boolean)) counts[id] = null;
    else if (sum) counts[id] = sum;
    else if (old) carried[id] = old;
    // 写着 0 的是手动清零的；选料时没盘点到的星级也先写着 0，不算
    else if (!inventory.unread_levels?.[id]) edited[id] = at;
  }
  return {
    at,
    unknown: unresolvedStacks(inventory).filter(({ material }) => !material).length,
    counts,
    ...(Object.keys(carried).length ? { carried: { at: Date.parse(inventory.carried_at ?? '') || at, counts: carried } } : {}),
    ...(Object.keys(edited).length ? { edited } : {}),
  };
}

/** 背包文件换成页面用的样子 */
export function bagShelves(sections: BackpackSections, ingredients: CuisineInventory | null = null): BagShelves {
  const shelves: BagShelves = {};
  for (const key of BAG_SECTIONS) {
    const section = sections[key];
    if (!section) continue;
    shelves[key] = {
      at: Date.parse(section.updated_at),
      unknown: section.unknown,
      counts: section.items,
      ...(section.carried && section.carried_at
        ? { carried: { at: Date.parse(section.carried_at), counts: section.carried } }
        : {}),
      ...(section.edited
        ? { edited: Object.fromEntries(Object.entries(section.edited).map(([id, at]) => [id, Date.parse(at)])) }
        : {}),
      ...(section.source === 'manual' ? { manual: true } : {}),
    };
  }
  if (ingredients) shelves.ingredients = ingredientShelf(ingredients);
  return shelves;
}

/** 一类物品里的一件。背包里没有时为 null */
export function bagEntry(shelf: BagShelf | undefined, id: string): BagEntry | null {
  if (!shelf) return null;
  if (id in shelf.counts) {
    const edited = shelf.edited?.[id];
    return { count: shelf.counts[id], at: edited ?? shelf.at, old: false, ...(edited === undefined ? {} : { edited: true }) };
  }
  if (shelf.carried && id in shelf.carried.counts) return { count: shelf.carried.counts[id], at: shelf.carried.at, old: true };
  return null;
}

/** 整个背包里的一件，不用知道它在哪个页签。在几个页签里都有时是同一份，取最近读到的 */
export function findInBag(shelves: BagShelves, id: string): BagEntry | null {
  const entries = Object.values(shelves).map((shelf) => bagEntry(shelf, id)).filter((entry) => entry !== null);
  return entries.sort((a, b) => Number(a.old) - Number(b.old) || b.at - a.at)[0] ?? null;
}

/**
 * 背包里现在有几件这种材料。null 是不知道：没扫描过能看到它的页签，没看清，只有以前的旧数，
 * 或者那个页签有格子没认准、可能就是它
 */
export function heldInBag(shelves: BagShelves, id: string): number | null {
  const entry = findInBag(shelves, id);
  if (entry) return entry.old ? null : entry.count;
  if (shelves[materialShelf(id)]?.edited?.[id] !== undefined) return 0;  // 手动拿掉的
  const shelf = shelves[materialTab(getMaterialById(Number(id))?.category)];
  return shelf && !shelf.manual && !shelf.unknown ? 0 : null;
}
