/** 今天谁的格连商店在卖这几样：每样搜一次聚合站。店每天刷新，结果只在查的那一天有效。只查国服 */
import { aggregatorWindowKey, getItemStarCode, isStillOpen, type AggregatorListData } from '@/catalog/listing';
import { normalizeVisitStarCode } from '@/catalog/starCode';
import { loggers } from '@/utils/logger';
import { aggregatorFetch } from './aggregatorService';

const LISTINGS_PER_ITEM = 50;
/** 连着几样都查不了，就不再往下查 */
const MAX_FAILURES = 2;

/** 店里的今天 */
export const shopDay = () => aggregatorWindowKey('shop_items');

export interface OffersToday {
  /** 哪一天的店：过了刷新时间就作废 */
  day: string;
  /** 查完的时间，毫秒 */
  at: number;
  /** 星空码 → 卖哪些 */
  offers: ReadonlyMap<string, ReadonlySet<string>>;
  /** 网络出错没查成的 */
  failed: readonly string[];
}

/** 今天谁的店在卖这件东西 */
async function sellersOf(name: string, day: string): Promise<string[]> {
  const response = await aggregatorFetch<AggregatorListData>({ endpoint: 'shop_items', search: name, page: 1, limit: LISTINGS_PER_ITEM });
  if (response.stale || response.windowKey !== day) throw new Error('不是今天的数据');
  return (response.data.items ?? [])
    .filter((listing) => String(listing.item_name ?? '').trim() === name && isStillOpen(listing))
    .map((listing) => normalizeVisitStarCode(getItemStarCode(listing)))
    .filter(Boolean);
}

/** `names`：编号 → 中文名。每查完一样，用 `onProgress` 说查了几样 */
export async function offersToday(names: ReadonlyMap<string, string>, onProgress: (done: number) => void): Promise<OffersToday> {
  const day = shopDay();
  const offers = new Map<string, Set<string>>();
  const failed: string[] = [];
  let failures = 0;
  let done = 0;
  for (const [id, name] of names) {
    try {
      if (failures >= MAX_FAILURES) failed.push(id);
      else {
        for (const star of await sellersOf(name, day)) offers.set(star, (offers.get(star) ?? new Set()).add(id));
        failures = 0;
      }
    } catch (error) {
      loggers.app.warn('查谁的店在卖失败:', error);
      failed.push(id);
      failures++;
    }
    onProgress(++done);
  }
  return { day, at: Date.now(), offers, failed };
}
