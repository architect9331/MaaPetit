/**
 * 背包里的家具和服饰（「扫描背包」的结果），图鉴卡片和筛选用。
 *
 * 存在同一账号的背包文件里（`services/backpackService.ts`）。每次扫描整份替换扫到的那一类；没认准的格子不存，只记个数。
 */
import type { BackpackScan, BackpackScans, BackpackSections } from '@/services/backpackService';
import { livingIdResolver } from './albumProgress';
import type { LivingCatalogId } from './livingCatalog';

export const BAG_SECTIONS: readonly LivingCatalogId[] = ['furniture', 'clothing'];

/** agent 报告里的一个页签（cache/bag-scan.json，handbook/l4/bag_scan.py）；`count` 为 null：认出了物品，没看清数量 */
export interface BagTabResult {
  cells: number;
  unknown: number;
  items: { name: string; count: number | null }[];
}
export type BagResults = Partial<Record<LivingCatalogId, BagTabResult>>;

/** 一类物品现在知道的件数 */
export interface BagShelf {
  /** 扫描时间，毫秒 */
  at: number;
  /** 没认准的格数 */
  unknown: number;
  /** 图鉴 id → 件数；null 是在背包里但没看清数量 */
  counts: Readonly<Record<string, number | null>>;
  /** 这次没看到、但有格子没认准，不能断定用完了的物品：沿用之前的件数，`at` 是其中最早的扫描时间 */
  carried?: { at: number; counts: Readonly<Record<string, number | null>> };
}
export type BagShelves = Partial<Record<LivingCatalogId, BagShelf>>;

const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;
const isCells = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

function validTab(value: unknown): value is BagTabResult {
  const tab = value as BagTabResult | null | undefined;
  return typeof tab === 'object' && tab !== null && isCells(tab.cells) && isCells(tab.unknown) && Array.isArray(tab.items)
    && tab.cells === tab.items.length + tab.unknown  // 每一格要么认出来了，要么没认准
    && tab.items.every((item) => typeof item?.name === 'string' && (item.count === null || isCount(item.count)));
}

/** 把报告换成图鉴 id；图鉴里没有的名字按没认准算。报告格式不对时返回 null。先调用 `loadLivingCatalogs` */
export function countBag(results: BagResults | null | undefined): BackpackScans | null {
  const scans: BackpackScans = {};
  for (const section of BAG_SECTIONS) {
    const tab = results?.[section];
    if (tab === undefined) continue;
    if (!validTab(tab)) return null;
    const idOf = livingIdResolver(section);
    const items: BackpackScan['items'] = {};
    let unknown = tab.unknown;
    for (const { name, count } of tab.items) {
      const id = idOf(name);
      if (id === null) unknown++;
      // 同一件占了几格时加起来；有一格没看清，总数就不知道
      else if (!(id in items)) items[id] = count;
      else items[id] = items[id] === null || count === null ? null : items[id] + count;
    }
    scans[section] = { items, unknown };
  }
  return Object.keys(scans).length ? scans : null;
}

/** 背包文件里的两类换成页面用的样子 */
export function bagShelves(sections: BackpackSections): BagShelves {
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
    };
  }
  return shelves;
}

/** 一件物品的件数和它是什么时候读到的；`old` 是沿用的旧数。背包里没有时为 null */
export function bagEntry(shelf: BagShelf | undefined, id: string): { count: number | null; at: number; old: boolean } | null {
  if (!shelf) return null;
  if (id in shelf.counts) return { count: shelf.counts[id], at: shelf.at, old: false };
  if (shelf.carried && id in shelf.carried.counts) return { count: shelf.carried.counts[id], at: shelf.carried.at, old: true };
  return null;
}
