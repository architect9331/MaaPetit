import { useMarketPolling, type MarketPolicy } from './useMarketPolling';
import type { AggregatorListData } from '@/market/contract';
import i18n from '@/i18n';
import { aggregatorFetch, aggregatorWindowKey } from '@/services/aggregatorService';

import {
  buildAggregatorReminderItemText,
  dispatchDueAggregatorItemSubscriptions,
  loadAggregatorItemSubscriptions,
  persistShoppingDispatch,
  retryShoppingSettlement,
} from '@/aggregator/aggregatorItemSubscriptions';
import { expandLocalizedMarketSearch, marketItemName, resolvePrimaryChineseSearch } from '@/components/aggregator/aggregatorLocale';
import { isGametaSource } from '@/components/aggregator/aggregatorUtils';

const shopping: MarketPolicy<ReturnType<typeof loadAggregatorItemSubscriptions>> = {
  kind: 'shopping',
  intervalMs: 30_000,
  due(now) {
    if (!retryShoppingSettlement()) return;
    const items = loadAggregatorItemSubscriptions();
    if (items.some(item => !item.sentAt && item.remindAt <= now)) return items;
  },
  async run(subscriptions, { source, checkedAt, current, requestId, submit }) {
    const external = isGametaSource(source);
    const result = await dispatchDueAggregatorItemSubscriptions(
      subscriptions,
      checkedAt,
      async (itemName) => {
        if (!current()) return [];
        const search = external
          ? expandLocalizedMarketSearch(itemName, i18n.language)
          : (resolvePrimaryChineseSearch(itemName, i18n.language) || itemName);
        const response = await aggregatorFetch<AggregatorListData>({
          endpoint: 'shop_items',
          search,
          page: 1,
          limit: 50,
          ...(external ? { source } : {}),
        });
        if (!current() || response.stale || response.windowKey !== aggregatorWindowKey('shop_items', Date.now(), source)) {
          throw new Error('Shop item data is stale');
        }
        return response.data.items ?? [];
      },
      (content, items) => persistShoppingDispatch(items, requestId, Date.now(),
        () => submit(i18n.t('aggregator.subscriptions.notificationTitle'), content), current),
      (itemName, listings) => {
        const isCjkLang = /^(?:zh|ja)/i.test(i18n.language);
        return buildAggregatorReminderItemText(itemName, listings, {
          noListings: i18n.t('aggregator.subscriptions.notificationNoListings'),
          noStarCodes: i18n.t('aggregator.subscriptions.notificationNoStarCodes'),
          starCodes: i18n.t('aggregator.subscriptions.notificationStarCodes'),
          formatItemName: (name) => marketItemName(name, i18n.language),
          resolveCanonical: (token) => resolvePrimaryChineseSearch(token, i18n.language),
          listSeparator: isCjkLang ? '、' : ', ',
        });
      },
      (items) => {
        if (!current()) return [];
        const latest = loadAggregatorItemSubscriptions();
        return items.filter((snapshot) => latest.some((item) =>
          item.id === snapshot.id && item.itemName === snapshot.itemName
            && item.remindAt === snapshot.remindAt && !item.sentAt
            && item.remindAt <= Date.now(),
        ));
      },
    );
    return result.retryIds.length ? 'retry' : 'done';
  },
};

export function useAggregatorItemSubscriptionNotifier(): void {
  useMarketPolling(shopping);
}
