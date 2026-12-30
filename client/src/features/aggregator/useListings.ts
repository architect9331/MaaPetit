import { pricePageBudget } from '@/services/aggregatorPages';
import { useMemo } from 'react';
import type { AggregatorFetchRequest, ShopProductFilters } from '@/services/aggregatorContract';
import { AGGREGATOR_CHANNELS, CHANNEL_ENDPOINT_MAP, type AggregatorChannel } from '@/catalog/listing';
import { isGametaSource, type AggregatorSource } from '@/catalog/aggregatorSource';
import { isPinyinSearchQuery } from '@/utils/pinyinSearch';
import { resolvePrimaryChineseSearch } from '@/catalog/itemNames';
import { LOCAL_SEARCH_MAX_PAGES, LOCAL_SEARCH_PAGE_LIMIT, useAggregatorFeed } from './useAggregatorFeed';
import { EMPTY_SHOP_FILTERS, SHOP_FILTER_GROUP_ORDER, type AggregatorShopFilters } from '@/catalog/shopTags';

/** The site cannot search in these */
function isLocalSearchChannel(channel: AggregatorChannel): boolean {
  return channel === 'vegetable_price' || channel === 'featured_flower';
}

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

/** What can be done on the site of this source */
export function siteFor(source: AggregatorSource) {
  return isGametaSource(source) ? gameta : community;
}

/** What the player has chosen on the page */
interface Chosen {
  source: AggregatorSource;
  channel: AggregatorChannel;
  language: string;
  search: string;
  exact: string | null;
  serverSearchFallback: boolean;
  fullShop: boolean;
  filters: AggregatorShopFilters;
  habitat: boolean;
  flower: string;
}

/** Asks the site for the listings that the page shows, as much of the choice as the site can take. The rest is done here (`records/listingFilters`) */
export function useListings({
  source, channel, language, search, exact, serverSearchFallback, fullShop, habitat, flower, filters,
}: Chosen) {
  const site = siteFor(source);
  const plan = useMemo(() => planShopFilters(filters), [filters]);
  const shop = channel === 'shop';
  const localSearchActive = Boolean(search) && (site.searchCatalogLocally || isLocalSearchChannel(channel));
  const hasServerSearch = !site.searchCatalogLocally && !isLocalSearchChannel(channel);
  const localPinyinSearch = hasServerSearch && language.toLowerCase().startsWith('zh')
    && isPinyinSearchQuery(search) && !serverSearchFallback;
  const habitatLocalPinyin = shop && habitat && localPinyinSearch;
  // A full catalog is needed for cross-page filters and sorting. Keep ordinary
  // browsing on the first batch for providers that support product pagination.
  const fullCatalog = shop && (site.searchCatalogLocally || fullShop || plan.multi || localPinyinSearch);
  // A crop query removes other quotes. Rank complete player listings before slicing the UI page.
  const prices = channel === 'vegetable_price';
  const aggregateAllPages = prices || localSearchActive || fullCatalog;
  const fetchLimit = shop ? (site.groupedProducts && habitat ? 100 : site.productBatch) : aggregateAllPages ? LOCAL_SEARCH_PAGE_LIMIT : 24;
  const fetchSearch = hasServerSearch && !localPinyinSearch && search
    ? exact || resolvePrimaryChineseSearch(search, language) || search : '';
  const query = useMemo<AggregatorFetchRequest>(() => ({
    endpoint: CHANNEL_ENDPOINT_MAP[channel],
    page: 1,
    limit: fetchLimit,
    ...(fetchSearch ? { search: fetchSearch } : {}),
    ...(shop && site.groupedProducts ? { habitat, shop: { kind: 'products' as const, ...(Object.keys(plan.remote).length ? { filters: plan.remote } : {}) } } : {}),
    ...(channel === 'featured_flower' ? { flower } : {}),
    ...(source === 'cn' ? {} : { source }),
  }), [channel, fetchLimit, fetchSearch, shop, site, habitat, flower, source, plan]);
  const feed = useAggregatorFeed(query, {
    aggregateAllPages,
    maxPages: prices ? pricePageBudget(source)
      : site.searchCatalogLocally && localSearchActive && !shop ? 80 : LOCAL_SEARCH_MAX_PAGES,
    preserveSearch: shop && Boolean(fetchSearch),
  });
  return {
    localFilters: site.groupedProducts ? plan.local : filters,
    query, feed, aggregateAllPages, localSearchActive, localPinyinSearch, habitatLocalPinyin,
    clientSearch: shop && site.searchCatalogLocally ? exact || search : localSearchActive || localPinyinSearch ? search : '',
  };
}
