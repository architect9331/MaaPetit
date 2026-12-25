/** 家具「自动制作」的队列：加进来、排顺序、改件数，对照背包看材料够不够，读 agent 的报告 */
import type { Wishes } from '@/services/wishlistService';
import { heldInBag, type BagShelves } from './bagLiving';
import { craftProfit, type CraftProfit } from './craftProfit';
import type { LivingCatalog } from './livingCatalog';
import { groupWishes } from './wishlist';

export const CRAFT_QUEUE_KEY = 'maapetit-craft-queue-v1';
/** 和 agent 的 next/l4/craft_queue.py 一致 */
export const MAX_CRAFT_KINDS = 100;
export const MAX_CRAFT_COUNT = 999;

/** 要做的一种家具（图鉴 id）和还要做几件 */
export interface CraftEntry {
  id: string;
  count: number;
}

const clampCount = (count: number) => Math.min(MAX_CRAFT_COUNT, Math.max(1, Math.round(count) || 1));

export function sanitizeCraftQueue(value: unknown): CraftEntry[] {
  if (!Array.isArray(value)) return [];
  const entries = new Map<string, CraftEntry>();
  for (const entry of value) {
    if (typeof entry?.id !== 'string' || typeof entry.count !== 'number' || entries.has(entry.id)) continue;
    entries.set(entry.id, { id: entry.id, count: clampCount(entry.count) });
  }
  return [...entries.values()].slice(0, MAX_CRAFT_KINDS);
}

/** 加在最后面；已经在队列里的不动 */
export function addCrafts(entries: readonly CraftEntry[], added: readonly CraftEntry[]): CraftEntry[] {
  return sanitizeCraftQueue([...entries, ...added]);
}

export function moveCraft(entries: readonly CraftEntry[], id: string, offset: -1 | 1): CraftEntry[] {
  const from = entries.findIndex((entry) => entry.id === id);
  const to = from + offset;
  if (from < 0 || to < 0 || to >= entries.length) return [...entries];
  const next = [...entries];
  [next[from], next[to]] = [next[to], next[from]];
  return next;
}

export function setCraftCount(entries: readonly CraftEntry[], id: string, count: number): CraftEntry[] {
  return entries.map((entry) => (entry.id === id ? { id, count: clampCount(count) } : entry));
}

/** 做好了 `made` 件：从要做的里减掉，做完的移出 */
export function takeCrafted(entries: readonly CraftEntry[], id: string, made: number): CraftEntry[] {
  return entries.flatMap((entry) => (entry.id !== id ? [entry] : entry.count > made ? [{ id, count: entry.count - made }] : []));
}

/** 愿望单里选了「自己做」、还不在队列里的 */
export function craftWishes(catalog: LivingCatalog, wishes: Wishes, entries: readonly CraftEntry[]): CraftEntry[] {
  const queued = new Set(entries.map(({ id }) => id));
  return groupWishes(catalog, wishes).craft.filter(({ id }) => !queued.has(id)).map(({ id, count }) => ({ id, count }));
}

export interface CraftNeed {
  /** 材料的中文名 */
  name: string;
  need: number;
  have: number | null;
}

export interface CraftEstimate {
  /** 整个队列要用的材料，缺得多的在前 */
  materials: CraftNeed[];
  /** 从上往下做，每种现在能做几件；null 是不知道 */
  possible: ReadonlyMap<string, number | null>;
}

/** 按背包里的件数估算。同一种材料按队列的顺序先到先得，和制作时一样 */
export function estimateCrafts(catalog: LivingCatalog, entries: readonly CraftEntry[], shelves: BagShelves): CraftEstimate {
  const needs = new Map<string, { need: number; have: number | null; left: number | null }>();
  const possible = new Map<string, number | null>();
  for (const { id, count } of entries) {
    const recipe = Object.entries(catalog.byId.get(id)?.craft ?? {});
    let most: number | null = recipe.length ? count : null;
    for (const [material, each] of recipe) {
      const have = heldInBag(shelves, material);
      const seen = needs.get(material) ?? { need: 0, have, left: have };
      seen.need += each * count;
      needs.set(material, seen);
      if (seen.left === null) most = null;
      else if (most !== null) most = Math.min(most, Math.floor(seen.left / each));
    }
    possible.set(id, most);
    for (const [material, each] of recipe) {
      const seen = needs.get(material);
      if (seen && seen.left !== null) seen.left = Math.max(0, seen.left - each * (most ?? count));
    }
  }
  const lacking = ({ need, have }: CraftNeed) => (have === null ? 0 : Math.max(0, need - have));
  return {
    materials: [...needs].map(([material, { need, have }]) => ({ name: catalog.materialName(material), need, have }))
      .sort((a, b) => lacking(b) - lacking(a) || b.need - a.need),
    possible,
  };
}

export interface CraftEarnings {
  /** 每种要做的件数一共赚多少碎钱；null 是有原料查不到卖价，算不出 */
  profits: ReadonlyMap<string, number | null>;
  /** 算得出的那些合起来；一种也算不出时是 null */
  total: CraftProfit | null;
  /** 算不出的有几种 */
  unpriced: number;
}

/** 整个队列都做完、都卖掉，比直接卖原料多得多少 */
export function craftEarnings(catalog: LivingCatalog, entries: readonly CraftEntry[]): CraftEarnings {
  const profits = new Map<string, number | null>();
  const total: CraftProfit = { sell: 0, materials: 0, starred: false };
  let unpriced = 0;
  for (const { id, count } of entries) {
    const piece = craftProfit(catalog.byId.get(id) ?? {});
    profits.set(id, piece && (piece.sell - piece.materials) * count);
    if (!piece) {
      unpriced++;
      continue;
    }
    total.sell += piece.sell * count;
    total.materials += piece.materials * count;
    total.starred ||= piece.starred;
  }
  return { profits, total: unpriced < entries.length ? total : null, unpriced };
}

const STATES = ['waiting', 'working', 'done', 'short', 'missing', 'failed', 'unknown'] as const;
export type CraftState = (typeof STATES)[number];

/** 报告里的一种家具：要做几件、做好了几件、现在怎样，还缺什么材料（中文名 → 件数） */
export interface CraftLine {
  id: string;
  name: string;
  count: number;
  made: number;
  state: CraftState;
  lacking: Record<string, number>;
}

const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

/** agent 报告（cache/craft-queue.json）里的队列；格式不对的不要 */
export function craftLines(value: unknown): CraftLine[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((line) => {
    if (typeof line?.id !== 'string' || typeof line.name !== 'string' || !isCount(line.count) || !isCount(line.made)
      || !STATES.includes(line.state)) return [];
    const lacking = Object.fromEntries(Object.entries(line.lacking ?? {}).filter((entry): entry is [string, number] => isCount(entry[1])));
    return [{ id: line.id, name: line.name, count: line.count, made: line.made, state: line.state, lacking }];
  });
}

/** 报告里说做过、背包里有，或者这次做好了的家具（图鉴 id）。没写到的不代表没有，可能只是没翻到 */
export function craftSeen(catalog: LivingCatalog, report: { queue?: unknown; crafted?: unknown; carried?: unknown } | null): Set<string> {
  const names = new Set([report?.crafted, report?.carried].flatMap((list) => (Array.isArray(list) ? list : [])));
  const seen = catalog.items.filter(({ name }) => names.has(name)).map(({ id }) => String(id));
  const made = craftLines(report?.queue).filter((line) => line.made > 0 && catalog.ids.has(line.id)).map(({ id }) => id);
  return new Set([...seen, ...made]);
}
