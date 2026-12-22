import { useMemo } from 'react';
import type { AggregatorChannel, AggregatorFetchRequest, ShopProductFilters } from '@/market/contract';
import type { AggregatorSource } from '@/types/config';
import { isPinyinSearchQuery } from '@/utils/pinyinSearch';
import { resolvePrimaryChineseSearch } from './aggregatorLocale';
import { AGGREGATOR_CHANNELS, CHANNEL_ENDPOINT_MAP, isGametaSource, isLocalSearchChannel } from './aggregatorUtils';
import { LOCAL_SEARCH_MAX_PAGES, LOCAL_SEARCH_PAGE_LIMIT, useAggregatorFeed } from './useAggregatorFeed';

import { EMPTY_SHOP_FILTERS, SHOP_FILTER_GROUP_ORDER, type AggregatorShopFilters } from './aggregatorShopFilters';

const filterParams = {
  categories: 'cat', subcategories: 'sub', itemTypes: 'type', colors: 'color',
  materials: 'material', styles: 'style', qualities: 'quality',
} as const;

// The CN endpoint ANDs groups but accepts only one value per group.
export function planShopFilters(filters: AggregatorShopFilters) {
  const remote: ShopProductFilters = {};
  const local = { ...EMPTY_SHOP_FILTERS };
  let multi = false;
  for (const group of SHOP_FILTER_GROUP_ORDER) {
    const values = filters[group];
    if (values.length === 1) remote[filterParams[group]] = values[0];
    if (values.length > 1) {
      multi = true;
      local[group] = values;
    }
  }
  return { remote, local, multi };
}

const community = {
  channels: AGGREGATOR_CHANNELS,
  canPost: true,
  groupedProducts: true,
  hasResetSchedule: true,
  productBatch: 25,
  searchCatalogLocally: false,
};
const gameta = {
  channels: AGGREGATOR_CHANNELS.filter(name => name !== 'featured_flower') as readonly AggregatorChannel[],
  canPost: false,
  groupedProducts: false,
  hasResetSchedule: false,
  productBatch: 1000,
  searchCatalogLocally: true,
};

export function marketFor(source: AggregatorSource) {
  return isGametaSource(source) ? gameta : community;
}

interface MarketFilters {
  source: AggregatorSource;
  channel: AggregatorChannel;
  page: number;
  limit: number;
  language: string;
  search: string;
  exact: string | null;
  serverSearchFallback: boolean;
  fullShop: boolean;
  filters: AggregatorShopFilters;
  habitat: boolean;
  flower: string;
}

export function useMarketFeed({
  source, channel, page, limit, language, search, exact, serverSearchFallback, fullShop, habitat, flower, filters,
}: MarketFilters) {
  const market = marketFor(source);
  const plan = useMemo(() => planShopFilters(filters), [filters]);
  const shop = channel === 'shop';
  const localSearchActive = Boolean(search) && (market.searchCatalogLocally || isLocalSearchChannel(channel));
  const hasServerSearch = !market.searchCatalogLocally && !isLocalSearchChannel(channel);
  const localPinyinSearch = hasServerSearch && language.toLowerCase().startsWith('zh')
    && isPinyinSearchQuery(search) && !serverSearchFallback;
  const habitatLocalPinyin = shop && habitat && localPinyinSearch;
  // A full catalog is needed for cross-page filters and sorting. Keep ordinary
  // browsing on the first batch for providers that support product pagination.
  const fullCatalog = shop && (market.searchCatalogLocally || fullShop || plan.multi || localPinyinSearch);
  // A crop query removes other quotes. Rank complete player listings before slicing the UI page.
  const prices = channel === 'vegetable_price';
  const aggregateAllPages = prices || localSearchActive || fullCatalog;
  const fetchPage = shop || aggregateAllPages ? 1 : page;
  const fetchLimit = shop ? (market.groupedProducts && habitat ? 100 : market.productBatch) : aggregateAllPages ? LOCAL_SEARCH_PAGE_LIMIT : limit;
  const fetchSearch = hasServerSearch && !localPinyinSearch && search
    ? exact || resolvePrimaryChineseSearch(search, language) || search : '';
  const query = useMemo<AggregatorFetchRequest>(() => ({
    endpoint: CHANNEL_ENDPOINT_MAP[channel],
    page: fetchPage,
    limit: fetchLimit,
    ...(fetchSearch ? { search: fetchSearch } : {}),
    ...(shop && market.groupedProducts ? { habitat, shop: { kind: 'products' as const, filters: plan.remote } } : {}),
    ...(channel === 'featured_flower' ? { flower } : {}),
    ...(source === 'cn' ? {} : { source }),
  }), [channel, fetchPage, fetchLimit, fetchSearch, shop, market, habitat, flower, source, plan]);
  const feed = useAggregatorFeed(query, {
    aggregateAllPages,
    maxPages: prices && !market.searchCatalogLocally ? 40
      : prices || (market.searchCatalogLocally && localSearchActive && !shop) ? 80 : LOCAL_SEARCH_MAX_PAGES,
    preserveSearch: shop && Boolean(fetchSearch),
  });
  return {
    localFilters: market.groupedProducts ? plan.local : filters,
    query, feed, aggregateAllPages, localSearchActive, localPinyinSearch, habitatLocalPinyin,
    clientSearch: shop && market.searchCatalogLocally ? exact || search : localSearchActive || localPinyinSearch ? search : '',
  };
}
