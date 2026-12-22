import { useMarketPolling, type MarketPolicy } from './useMarketPolling';
import { fetchAggregatedPages, pricePageBudget } from '@/market/listingPages';
import { aggregatorFetch } from '@/services/aggregatorService';
import type { AggregatorListData } from '@/market/contract';
import i18n from '@/i18n';

import { loggers } from '@/utils/logger';
import { marketItemName } from '@/components/aggregator/aggregatorLocale';
import {
  buildAggregatorVegetablePriceAlertText,
  dispatchAggregatorVegetablePriceSubscriptions,
  loadAggregatorVegetablePriceSubscriptions,
  persistVegetablePriceDispatch,
  retryVegetablePriceSettlement,
} from '@/aggregator/aggregatorVegetablePriceSubscriptions';

const prices: MarketPolicy<ReturnType<typeof loadAggregatorVegetablePriceSubscriptions>> = {
  kind: 'vegetablePrice',
  intervalMs: 5 * 60_000,
  minWakeMs: 30_000,
  due() {
    if (!retryVegetablePriceSettlement()) return;
    const items = loadAggregatorVegetablePriceSubscriptions();
    if (items.length) return items;
  },
  async run(subscriptions, { source, checkedAt, current, requestId, submit }) {
    const result = await dispatchAggregatorVegetablePriceSubscriptions(
      subscriptions,
      checkedAt,
      async (crop) => {
        if (crop) {
          const top = await aggregatorFetch<AggregatorListData>({
            endpoint: 'vegetable_prices', crop, sort: 'price', order: 'desc', page: 1, limit: 10,
          });
          return { items: top.data.items, stale: top.stale, windowKey: top.windowKey };
        }
        const external = source && source !== 'cn';
        const response = await fetchAggregatedPages({
          endpoint: 'vegetable_prices',
          ...(external ? { source } : {}),
        }, false, () => !current(), pricePageBudget(source), false);
        return response
          ? { items: response.data.items, truncated: response.data.hasMore, stale: response.stale, windowKey: response.windowKey }
          : { items: [], stale: true };
      },
      (content, batch) => persistVegetablePriceDispatch(batch, requestId,
        () => submit(i18n.t('aggregator.priceSubscriptions.notificationTitle'), content), current),
      (batch) => {
        const isCjkLang = /^(?:zh|ja)/i.test(i18n.language);
        return buildAggregatorVegetablePriceAlertText(batch, {
          targetReached: i18n.t('aggregator.priceSubscriptions.targetReached'),
          price: i18n.t('aggregator.priceSubscriptions.price'),
          starCodes: i18n.t('aggregator.priceSubscriptions.starCodes'),
          noStarCodes: i18n.t('aggregator.priceSubscriptions.noStarCodes'),
          currency: i18n.t('aggregator.currency'),
          formatCropName: (crop) => marketItemName(crop, i18n.language),
          listSeparator: isCjkLang ? '、' : ', ',
        });
      },
      loadAggregatorVegetablePriceSubscriptions,
      {
        isActive: current,
        source,
        onFetchError: (error) => {
          loggers.app.warn('聚合站菜价订阅读取失败，已跳过本轮:', error);
        },
      },
    );
    return result.sendFailed || result.hadFailures || result.hasMore ? 'retry' : 'done';
  },
};

export function useAggregatorVegetablePriceSubscriptionNotifier(): void {
  useMarketPolling(prices);
}
