import { useMarketPolling, type MarketPolicy } from './useMarketPolling';
import type { AggregatorListData } from '@/market/contract';
import i18n from '@/i18n';
import { aggregatorFetch } from '@/services/aggregatorService';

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
        const response = await aggregatorFetch<AggregatorListData>({
          endpoint: 'vegetable_prices',
          crop: crop ?? undefined,
          sort: 'price',
          order: 'desc',
          page: 1,
          limit: 50,
          ...(source && source !== 'cn' ? { source } : {}),
        });
        return {
          items: response.data.items ?? [],
          stale: response.stale,
          windowKey: response.windowKey,
        };
      },
      // Keep the high-water mark for uncertain sends too. A higher price
      // or a new market window remains a distinct notification.
      (content, batch) => persistVegetablePriceDispatch(batch, requestId,
        () => submit(i18n.t('aggregator.priceSubscriptions.notificationTitle'), content), current),
      (batch) => {
        const isCjkLang = /^(?:zh|ja)/i.test(i18n.language);
        return buildAggregatorVegetablePriceAlertText(batch, {
          allCrops: i18n.t('aggregator.priceSubscriptions.allCrops'),
          highestPrice: i18n.t('aggregator.priceSubscriptions.highestPrice'),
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
        onFetchError: (_subscription, error) => {
          loggers.app.warn('聚合站菜价订阅读取失败，已跳过该项:', error);
        },
      },
    );
    return result.sendFailed || result.hadFailures || result.hasMore ? 'retry' : 'done';
  },
};

export function useAggregatorVegetablePriceSubscriptionNotifier(): void {
  useMarketPolling(prices);
}
