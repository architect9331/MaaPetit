import type { AggregatorItem, ShopSellerPage } from '@/market/contract';
import type { AggregatorSource } from '@/types/config';
import { aggregatorFetch } from '@/services/aggregatorService';
import { isActiveShoppingListing } from '@/aggregator/aggregatorItemSubscriptions';
import { expandLocalizedMarketSearch } from './aggregatorLocale';
import { getItemStarCode, isGametaSource } from './aggregatorUtils';
import { fetchAggregatedPages, LOCAL_SEARCH_MAX_PAGES, responseBelongsToWindow } from './useAggregatorFeed';

export function appendSellers(previous: AggregatorItem[], rows: AggregatorItem[], name: string) {
  const seen = new Set(previous.map(getItemStarCode));
  const result = [...previous];
  for (const row of rows) {
    const code = getItemStarCode(row).toUpperCase();
    if (!code || seen.has(code)) continue;
    seen.add(code);
    result.push({ ...row, item_name: name, star_code: code });
  }
  return result;
}

export interface Sellers {
  rows: AggregatorItem[];
  nextOffset: number | null;
}

export function previewSellers(item: AggregatorItem | undefined): Sellers {
  const preview = item?.codes ?? [];
  const count = item?.seller_count;
  // The preview is capped at 12. seller_count can lag behind the actual listings.
  const more = count == null || preview.length >= 12 || count > preview.length;
  return {
    rows: appendSellers([], preview, item?.item_name ?? ''),
    nextOffset: !more ? null : count == null ? 0 : preview.length,
  };
}

export async function fetchSellers(
  item: AggregatorItem | undefined, name: string, source: AggregatorSource,
  language: string, offset: number, cancelled: () => boolean,
): Promise<Sellers> {
  if (item?.codes) {
    const response = await aggregatorFetch<ShopSellerPage>({
      endpoint: 'shop_items', shop: { kind: 'sellers', name, offset }, limit: 20,
    });
    const page = response.data;
    if (!responseBelongsToWindow(response, Date.now()) || page.item_name !== name
      || page.offset !== offset || !Array.isArray(page.codes)) throw new Error('Unexpected seller page');
    // Advance by raw rows even when the page overlaps the preview.
    const next = offset + page.codes.length;
    return { rows: page.codes, nextOffset: page.codes.length && next < page.total ? next : null };
  }

  const query = async (search: string) => {
    const response = await fetchAggregatedPages(
      { endpoint: 'shop_items', source, search }, false, cancelled, LOCAL_SEARCH_MAX_PAGES, true,
    );
    return response?.data.items ?? [];
  };
  const byId = async (id: string) => (await query('#' + id))
    .filter(row => String(row.id).startsWith('glenn-' + id + '-'));
  const id = item && String(item.id).match(/^glenn-(?:cat-)?(\d+)/)?.[1];
  if (id) return { rows: await byId(id), nextOffset: null };

  // Shopping list entries only carry a name. GameTA text search caps each product at 30.
  const external = isGametaSource(source);
  const rows = await query(external ? expandLocalizedMarketSearch(name, language) : name);
  const matches = rows.filter(row => isActiveShoppingListing(name, row));
  const exactId = external && matches.length >= 30 && String(matches[0].id).match(/^glenn-(\d+)-/)?.[1];
  return { rows: exactId ? await byId(exactId) : matches, nextOffset: null };
}
