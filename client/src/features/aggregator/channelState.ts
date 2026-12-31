/** What the page is at: where another page may lead to, what is open over the list, and what of it goes with a channel or a source */
import type { TFunction } from 'i18next';
import type { SortField } from '@/components/ui/SortControl';
import type { AggregatorSource } from '@/catalog/aggregatorSource';
import { gameItemName } from '@/catalog/itemNames';
import type { AggregatorChannel, AggregatorItem } from '@/catalog/listing';
import type { LocalItemOrder } from '@/catalog/listingSearch';
import type { ShoppingItem } from '@/records/shoppingList';
import type { AggregatorMutateRequest } from '@/services/aggregatorContract';
import { siteFor } from './useListings';

export type AggregatorPanel = 'channel' | 'shoppingList' | 'priceSubscriptions';

/** 从别处打开时停在哪：一张清单，或者在一个频道里搜一样东西 */
export type AggregatorTarget = { panel: Exclude<AggregatorPanel, 'channel'> } | { search: string; channel: AggregatorChannel };

export type AggregatorOverlay =
  | { type: 'removeShoppingItem'; product: Omit<ShoppingItem, 'quantity'> }
  | { type: 'identity' }
  | { type: 'my_posts' }
  | { type: 'publish' }
  | { type: 'confirm'; item: AggregatorItem; action: AggregatorMutateRequest }
  | { type: 'help'; item: AggregatorItem }
  | { type: 'offers'; item: AggregatorItem }
  | { type: 'matches'; items: AggregatorItem[] }
  | { type: 'report_risk'; item: AggregatorItem }
  | null;

/** One thing that is searched for by its own name, while the box shows it in the language of the player */
export interface ExactShopTarget {
  display: string;
  canonical: string;
}

export function fallbackChannelForSource(source: AggregatorSource, current: AggregatorChannel): AggregatorChannel {
  return siteFor(source).channels.includes(current) ? current : 'shop';
}

export function resolveInitialExactShopTarget(initialSearch: string, displayQuery: string): ExactShopTarget | null {
  const canonical = initialSearch.trim();
  const display = displayQuery.trim();
  return canonical && display ? { display, canonical } : null;
}

export function buildLocalOrderFields(useShopCatalog: boolean, canPost: boolean, t: TFunction): SortField<LocalItemOrder>[] {
  const byName: SortField<LocalItemOrder> = { label: t('sorting.name'), value: 'name', direction: 'asc', reverse: 'nameDesc' };
  if (useShopCatalog) {
    return [
      { label: t('aggregator.catalogPlanets'), value: 'planetsDesc', direction: 'desc', reverse: 'planetsAsc' },
      byName,
      { label: t('aggregator.price'), value: 'priceAsc', direction: 'asc', reverse: 'priceDesc' },
    ];
  }
  const fields: SortField<LocalItemOrder>[] = [
    { label: t('sorting.published'), value: 'recent', direction: 'desc', reverse: 'oldest' },
    byName,
  ];
  if (canPost) fields.push({ label: t('sorting.likes'), value: 'likes', direction: 'desc', reverse: 'likesAsc' });
  return fields;
}

export function buildVegetablePriceFields(season: readonly string[], language: string) {
  return season.map((crop) => ({
    crop,
    label: gameItemName(crop, language),
    value: `desc:${crop}`,
    reverse: `asc:${crop}`,
    direction: 'desc' as const,
  }));
}
