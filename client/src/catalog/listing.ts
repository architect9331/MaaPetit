/**
 * A listing: one entry of a player on the site (聚合站), and how its fields are read. What it costs, who put it up and when, whether it is
 * still to be had, and how long such entries count at all. The site fills in these fields by more than one rule, and half of them may be
 * missing. So whoever has to do with listings asks here, also the reminders and the wishlist: with a reading of its own, one page would
 * send the player to a shop that the other shows as closed.
 */
import { cropPricesSince, gameDayStart, toServerDate } from '@/catalog/gameClock';
import { serverForSource, type AggregatorSource } from '@/catalog/aggregatorSource';

/** The five lists of the site, in their order on the page, and by which name it is asked for each and knows whose post in it is */
export const CHANNEL_ENDPOINT_MAP = {
  shop: 'shop_items',
  vegetable_price: 'vegetable_prices',
  featured_flower: 'featured_flowers',
  consignment: 'consignment_items',
  wanted: 'wanted_items',
} as const;
export type AggregatorChannel = keyof typeof CHANNEL_ENDPOINT_MAP;
export const AGGREGATOR_CHANNELS = Object.keys(CHANNEL_ENDPOINT_MAP) as readonly AggregatorChannel[];

/** What the site can be asked for */
export type AggregatorEndpoint = 'shop_items' | 'shop_hot' | 'shop_item_catalog' | 'vegetable_preset' | 'vegetable_prices' | 'vegetable_export' | 'featured_flowers' | 'consignment_items' | 'wanted_items' | 'wanted_offers' | 'my_posts';

/** Unknown upstream columns remain optional; UI should use guarded fallbacks. */
export interface AggregatorItem {
  id: string | number; star_code?: string; author_name?: string; author_uid?: string;
  /** CN product rows carry listing IDs only inside the embedded seller preview. */
  codes?: AggregatorItem[];
  seller_count?: number;
  item_name?: string; item_count?: number; price?: number | string | null; notes?: string | null;
  catalog_price?: number | string | null; catalog_category?: string | null;
  catalog_subcategory?: string | null; catalog_item_type?: string | null;
  catalog_style?: string | null; catalog_color?: string | null; catalog_colors?: string | null;
  catalog_material?: string | null; catalog_materials?: string | null;
  catalog_set?: string | null; catalog_quality?: string | null;
  description?: string; crops_data?: string; related_name?: string; related_value?: string | number;
  flower?: string; status?: string; created_at?: string; published_at?: string;
  [key: string]: unknown;
}

/** What the site answers with: one page of a list. `total` is how many there are in all */
export interface AggregatorPagination { page: number; limit: number; total: number; totalPages?: number; upstreamTotal?: number }
export interface AggregatorListData<T = AggregatorItem> {
  /** The goods of 格连商店, one entry for each with all who sell it, and not one for each listing */
  grouped?: boolean;
  recordCount?: number;
  items: T[]; pagination: AggregatorPagination; nextCursor?: string | null; hasMore?: boolean;
}

// ---- for how long it counts -----------------------------------------------------------------------------------------------------------

/** Since when the listings count that are there now, in ms. 格连商店 has new goods with each day of the game, and crops have new prices; the rest counts until it is taken down: 0 */
export function aggregatorWindowStartMs(endpoint: AggregatorEndpoint, now = Date.now(), source?: AggregatorSource): number {
  const server = serverForSource(source);
  if (endpoint === 'shop_items') return gameDayStart(now, server);
  if (['vegetable_prices', 'vegetable_preset', 'vegetable_export'].includes(endpoint)) return cropPricesSince(now, server);
  return 0;
}

/** The same as a text, which the host puts on every answer: 2026-12-27 for the shop, 2026-12-27#12 for prices, empty for the rest */
export function aggregatorWindowKey(endpoint: AggregatorEndpoint, now = Date.now(), source?: AggregatorSource): string {
  const start = aggregatorWindowStartMs(endpoint, now, source);
  if (!start) return '';
  const local = toServerDate(start, serverForSource(source)).toISOString();
  return endpoint === 'shop_items' ? local.slice(0, 10) : `${local.slice(0, 10)}#${local.slice(11, 13)}`;
}

/** A time of the site in ms. Without a zone it is that of China. Null when it is none */
export function siteTime(value: unknown): number | null {
  if (typeof value !== 'string' || !value) return null;
  const hasZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value);
  const normalized = value.replace(' ', 'T') + (hasZone ? '' : '+08:00');
  const timestamp = Date.parse(normalized);
  return Number.isFinite(timestamp) ? timestamp : null;
}

/** When it was put up */
export const listedAt = (item: { published_at?: unknown; created_at?: unknown } | null | undefined) => siteTime(item?.published_at) ?? siteTime(item?.created_at);

/** Only what counts now. An answer that came just before new goods or new prices still has the old ones */
export function filterAggregatorWindowItems(endpoint: AggregatorEndpoint, data: unknown, now = Date.now(), source?: AggregatorSource): unknown {
  if (!['vegetable_prices', 'shop_items'].includes(endpoint) || !data || typeof data !== 'object') return data;
  const record = data as Record<string, unknown>;
  if (!Array.isArray(record.items)) return data;
  const start = aggregatorWindowStartMs(endpoint, now, source);
  const items = record.items.filter(item => {
    const timestamp = listedAt(item);
    return timestamp === null || timestamp >= start;
  });
  const removed = record.items.length - items.length;
  if (!removed) return data;
  const pagination = { ...record.pagination as Record<string, number> };
  pagination.total = Math.max(0, Number(pagination.total ?? record.items.length) - removed);
  if (pagination.limit > 0) pagination.totalPages = Math.ceil(pagination.total / pagination.limit);
  return { ...record, items, pagination };
}

// ---- whether it still stands, whose it is, and what it costs ------------------------------------------------------------------------------

/** What the site calls a listing that is over: sold, the thing was found, taken down by its owner or by the site, or run out */
const OVER = new Set(['closed', 'fulfilled', 'sold_out', 'sold', 'completed', 'rejected', 'deleted', 'expired']);

/** Whether it is still worth going there. One without a state is, and so is one that the site has not looked at yet (`pending`) */
export function isStillOpen(item: { status?: unknown }): boolean {
  return !OVER.has(String(item.status ?? 'active').trim().toLowerCase().replace(/[\s-]+/g, '_'));
}

/** The star code as it stands there, not looked at more closely (`catalog/starCode`). Some answers write star_code, some starCode, and one may be blank */
export function getItemStarCode(item: { star_code?: unknown; starCode?: unknown }): string {
  for (const raw of [item.star_code, item.starCode]) {
    if (typeof raw === 'string' && raw.trim()) return raw.trim();
  }
  return '';
}

export function getItemAuthorUid(item: AggregatorItem): string {
  const raw = item.author_uid ?? item.game_uid ?? item.uid;
  return typeof raw === 'string' ? raw.trim() : typeof raw === 'number' && Number.isSafeInteger(raw) ? String(raw) : '';
}

export function getItemAuthorName(item: AggregatorItem): string {
  const raw = item.author_name ?? item.authorName;
  return typeof raw === 'string' ? raw.trim() : '';
}

export function getItemLikes(item: AggregatorItem): number {
  const raw = Number(item.likes ?? item.like_count ?? 0);
  return Number.isFinite(raw) && raw >= 0 ? Math.trunc(raw) : 0;
}

/** How many have offered to help somebody who wants a thing */
export function getItemOfferCount(item: AggregatorItem): number {
  const raw = Number(item.offer_count ?? item.offers_count ?? 0);
  return Number.isFinite(raw) && raw >= 0 ? Math.trunc(raw) : 0;
}

/** What it costs, or what it costs in the shop of the game when the seller says nothing. Null when nobody knows */
export function getItemDisplayPrice(item: AggregatorItem): number | null {
  const value = item.price ?? item.catalog_price;
  if ((typeof value !== 'number' && typeof value !== 'string') || (typeof value === 'string' && !value.trim())) return null;
  const price = Number(value);
  return Number.isFinite(price) && price >= 0 ? price : null;
}

/** The kinds of flowers that a colour of the day can be posted for */
export const FEATURED_FLOWER_TYPES = ['雏菊', '月季', '百合', '向日葵', '帝王花', '朱顶红', '矮牵牛'] as const;

/** In which list somebody else has what a player wants: the site says it with what it found for him. Null when it does not */
export function getWantedMatchChannel(item: AggregatorItem): 'shop' | 'consignment' | null {
  const raw = String(item.sourceType ?? item.source_type ?? '').trim().toLowerCase();
  if (!raw) return null;
  return raw === 'shop' || raw === 'gelian_shop' ? 'shop' : 'consignment';
}

// ---- crop prices ----------------------------------------------------------------------------------------------------------------------

/** What a crop can cost on a planet: from half of its price in the handbook to the double of it */
export const CROP_PRICE_RANGES: Readonly<Record<string, readonly [number, number]>> = {
  '小麦': [6, 24], '辣椒': [6, 24], '水稻': [6, 24], '大蒜': [6, 24], '火龙果': [6, 24],
  '番茄': [12, 48], '菠萝': [12, 48], '卷心菜': [12, 48], '玉米': [12, 48], '土豆': [12, 48],
  '甜瓜': [12, 48], '胡萝卜': [12, 48], '茄子': [12, 48], '黄瓜': [12, 48], '草莓': [12, 48],
  '百香果': [12, 48], '蓝莓': [12, 48],
};

/** The crops that a price can be posted for */
export const DEFAULT_VEGETABLE_CROPS: readonly string[] = Object.keys(CROP_PRICE_RANGES);

/** For a crop that is new in the game and not in the list, all that any of them costs */
export function getCropPriceRange(crop: string): readonly [number, number] {
  return Object.prototype.hasOwnProperty.call(CROP_PRICE_RANGES, crop) ? CROP_PRICE_RANGES[crop] : [0, 48];
}

export function isValidCropPrice(crop: string, price: number) {
  const [min, max] = getCropPriceRange(crop);
  return Number.isFinite(price) && price >= min && price <= max;
}

export interface CropPrice { crop: string; price: number; pct?: number }

/** Accept the site's crop:price strings and JSON forms without evaluating content. */
export function parseCropsData(value: unknown): CropPrice[] {
  if (typeof value === 'string') {
    try { const parsed: unknown = JSON.parse(value); if (parsed && typeof parsed === 'object') return parseCropsData(parsed); } catch { /* compact text format */ }
    return value.split(/[,，;；\n|]+/).flatMap(part => {
      const match = part.trim().match(/^(.+?)\s*[:：]\s*(\d+(?:\.\d+)?)$/);
      return match ? [{ crop: match[1].trim(), price: Number(match[2]) }] : [];
    });
  }
  if (Array.isArray(value)) return value.flatMap(parseCropsData);
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (typeof record.crop === 'string' && Number.isFinite(Number(record.price))) {
      const entry: CropPrice = { crop: record.crop, price: Number(record.price) };
      if (typeof record.pct === 'number' && Number.isFinite(record.pct)) entry.pct = record.pct;
      return [entry];
    }
    return Object.entries(record).flatMap(([crop, price]) => Number.isFinite(Number(price)) && Number(price) >= 0 ? [{ crop, price: Number(price) }] : []);
  }
  return [];
}

/** The prices that a listing of 今日菜价 names */
export function vegetablePrices(item: AggregatorItem): CropPrice[] {
  const prices = parseCropsData(item.crops_data);
  if (prices.length) return prices;
  const price = Number(item.related_value);
  if (item.related_name && Number.isFinite(price) && price > 0) return [{ crop: item.related_name, price }];

  // Some CN tickets retain only the generated title. Never infer a price from free-form notes.
  const match = /^(\S+)\s+(\d+)碎钱$/.exec(typeof item.title === 'string' ? item.title.trim() : '');
  if (!match || !Object.prototype.hasOwnProperty.call(CROP_PRICE_RANGES, match[1]) || !isValidCropPrice(match[1], Number(match[2]))) return [];
  return [{ crop: match[1], price: Number(match[2]) }];
}
