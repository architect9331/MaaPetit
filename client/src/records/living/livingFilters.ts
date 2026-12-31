/** 家具图鉴和服饰图鉴列出哪些、怎么排：看它们是什么样，也看玩家收集了没有、背包里有没有 */
import { livingWayGroup } from '@/catalog/livingWayGroups';
import { craftProfit } from '@/catalog/craftProfit';
import { matchesHandbookQuery } from '@/catalog/gameNames';
import { livingGiftReactions } from '@/catalog/giftReactions';
import { CRAFT_WAY, livingItemName, livingLabel, livingWays, type LivingCatalog, type LivingItem } from '@/catalog/livingCatalog';
import { EMPTY_NEIGHBOR_GIFT_FILTER, matchesGiftFilter, type NeighborGiftFilter } from '@/catalog/neighborGifts';
import { neighborVersionId } from '@/catalog/neighborVersion';
import { isMarked, matchesProgress, missingFirst, type Marked } from '@/records/marks';

export type LivingSort = 'default' | 'missingFirst' | 'qualityDesc' | 'priceAsc' | 'profitDesc';

/** 这份图鉴能用的排序：都不能自己做的（服饰）没有制作收益 */
export function livingSorts(catalog: LivingCatalog): LivingSort[] {
  const profit = catalog.items.some((item) => item.craft) ? ['profitDesc' as const] : [];
  return ['default', 'missingFirst', 'qualityDesc', 'priceAsc', ...profit];
}

export interface LivingFilters {
  query: string;
  group: string;
  kind: string;
  set: string;
  wayGroup: string;
  way: string;
  color: string;
  style: string;
  quality: string;
  /** 「bag」是背包里有 */
  progress: 'all' | 'missing' | 'owned' | 'bag';
  /** 只看有友邻版的服饰 */
  neighborOnly: boolean;
  sortBy: LivingSort;
}

export const ANY = 'any';

export const DEFAULT_LIVING_FILTERS: LivingFilters = {
  query: '', group: ANY, kind: ANY, set: ANY, wayGroup: ANY, way: ANY, color: ANY, style: ANY, quality: ANY, progress: 'all', neighborOnly: false, sortBy: 'default',
};

/** 正在挑送友邻的服饰：选了「友邻服饰」或某位友邻。这时价格、按钮都是友邻版的，不是普通款的 */
export const showsNeighborVersion = (catalog: LivingCatalog, filters: Pick<LivingFilters, 'neighborOnly'>, gifts: NeighborGiftFilter): boolean =>
  catalog.id === 'clothing' && (filters.neighborOnly || gifts.neighbor !== null);

/** 做一件多得多少碎钱；算不出的放最后 */
function profit(item: LivingItem): number {
  const crafted = craftProfit(item);
  return crafted ? crafted.sell - crafted.materials : Number.NEGATIVE_INFINITY;
}

export function filterLiving(
  catalog: LivingCatalog,
  filters: LivingFilters,
  owned: Marked,
  language: string,
  gifts: NeighborGiftFilter,
  inBag: (id: string) => boolean = () => false,
): LivingItem[] {
  const kinds = filters.group === ANY ? null : new Set(catalog.groups.find((group) => group.id === filters.group)?.kinds);
  const query = filters.query.trim();
  const neighborVersion = showsNeighborVersion(catalog, filters, gifts);
  const found = catalog.items.filter((item) =>
    (!kinds || kinds.has(item.kind))
    && (filters.kind === ANY || item.kind === filters.kind)
    && (filters.set === ANY || item.set === filters.set)
    && (filters.wayGroup === ANY || livingWays(item).some(way => livingWayGroup(catalog.id, way) === filters.wayGroup))
    && (filters.way === ANY || livingWays(item).includes(filters.way))
    && (filters.color === ANY || (item.colors?.includes(filters.color) ?? false))
    && (filters.style === ANY || (item.styles?.includes(filters.style) ?? false))
    && (filters.quality === ANY || item.quality === Number(filters.quality))
    && (filters.progress === 'bag' ? inBag(neighborVersion ? neighborVersionId(item.id) : String(item.id)) : matchesProgress(filters.progress, isMarked(owned, String(item.id))))
    && (!filters.neighborOnly || item.neighbor)
    && matchesGiftFilter(gifts, (neighborId) => livingGiftReactions(catalog, item, neighborId))
    && (!query || matchesHandbookQuery(
      query, item.name, livingItemName(item, language), item.set, item.set && livingLabel(item.set, language), item.sub,
      item.sub && livingLabel(item.sub, language),
    )));
  // 各处的货币不一样，比不了；只按格连商店的价格排，不在那里卖的放最后
  const price = neighborVersion ? 'neighborPrice' : 'glenn';
  const coins = (item: LivingItem) => item[price] ?? Number.POSITIVE_INFINITY;
  switch (filters.sortBy) {
    case 'missingFirst':
      return found.sort((a, b) => missingFirst(isMarked(owned, String(a.id)), isMarked(owned, String(b.id))));
    case 'qualityDesc':
      return found.sort((a, b) => b.quality - a.quality);
    case 'priceAsc':
      return found.sort((a, b) => (coins(a) === coins(b) ? 0 : coins(a) - coins(b)));
    case 'profitDesc':
      return found.sort((a, b) => (profit(a) === profit(b) ? 0 : profit(b) - profit(a)));
    default:
      return found;
  }
}

/** 两份清单都排除已经列出的物品，制作队列只接受能自己做的家具。 */
export function livingCandidates(
  catalog: LivingCatalog, mode: 'wish' | 'craft', query: string, language: string, listed: ReadonlySet<string>,
): LivingItem[] {
  const filters = { ...DEFAULT_LIVING_FILTERS, way: mode === 'craft' ? CRAFT_WAY : ANY, query };
  return filterLiving(catalog, filters, null, language, EMPTY_NEIGHBOR_GIFT_FILTER)
    .filter(({ id }) => !listed.has(String(id)));
}
