/** 目标菜价提醒: looks what others pay for crops now, and tells the player when one has reached the price that he set, with a few star codes to go to */
import { aggregatorWindowKey, type AggregatorItem, type AggregatorListData } from '@/catalog/listing';
import i18n from '@/i18n';
import { fetchAggregatedPages, pricePageBudget } from '@/services/aggregatorPages';
import { nextMessage, priceWindow, reachedPrices, waitingAlerts, type PriceAlert, type ReachedPrice } from '@/records/priceAlerts';
import { markAlertsSent, readPriceAlerts } from '@/records/priceAlerts/store';
import { aggregatorFetch } from '@/services/aggregatorService';
import { loggers } from '@/utils/logger';
import { nameList } from '@/utils/uiText';
import { createDelivery, useSubscriptionCheck, type Check, type SubscriptionCheck } from './subscriptionChecks';

const delivery = createDelivery();

const prices: SubscriptionCheck<readonly PriceAlert[]> = {
  kind: 'vegetablePrice',
  intervalMs: 5 * 60_000,
  minWakeMs: 30_000,
  due() {
    if (!delivery.settle()) return;
    const alerts = readPriceAlerts();
    if (alerts.length) return alerts;
  },
  async run(alerts, check) {
    const { source, checkedAt, current, requestId, submit } = check;
    const waiting = waitingAlerts(alerts, priceWindow(checkedAt, source));
    if (!waiting.length) return 'done';
    const offers = await offersNow(check);
    if (!current()) return 'retry';
    if (!offers) return 'retry';
    const reached = reachedPrices(waiting, offers.items, checkedAt, source);
    // There are more offers than were read, the highest first: a cheap crop may be among the rest. Only the Chinese site can be asked for one crop
    let failed = false;
    const unseen = offers.truncated && source === 'cn' ? waiting.filter(({ id }) => !reached.some(({ alert }) => alert.id === id)) : [];
    for (const alert of unseen) {
      if (!current()) return 'retry';
      const ofCrop = await offersNow(check, alert.crop);
      if (ofCrop) reached.push(...reachedPrices([alert], ofCrop.items, checkedAt, source));
      else failed = true;
    }
    if (!current()) return 'retry';
    const { batch, hasMore } = nextMessage(reached, readPriceAlerts());
    if (!batch.length) return failed ? 'retry' : 'done';
    const text = await textOf(batch);
    const delivered = await delivery.send(current, () => markAlertsSent(batch, requestId), () => submit(i18n.t('aggregator.priceSubscriptions.notificationTitle'), text));
    return !delivered || failed || hasMore ? 'retry' : 'done';
  },
};

/** What is paid now, for all crops or for this one; null when nobody can say */
async function offersNow({ source, checkedAt, current }: Check, crop?: string): Promise<{ items: AggregatorItem[]; truncated?: boolean } | null> {
  try {
    const response = crop
      ? await aggregatorFetch<AggregatorListData>({ endpoint: 'vegetable_prices', crop, sort: 'price', order: 'desc', page: 1, limit: 10 })
      : await fetchAggregatedPages({ endpoint: 'vegetable_prices', ...(source === 'cn' ? {} : { source }) }, false, () => !current(), pricePageBudget(source), false);
    if (!response || response.stale || response.windowKey !== aggregatorWindowKey('vegetable_prices', checkedAt, source)) return null;
    return { items: response.data.items, truncated: response.data.hasMore };
  } catch (error) {
    loggers.app.warn('聚合站菜价订阅读取失败，已跳过本轮:', error);
    return null;
  }
}

/** What the message says. The names of all things in every language are large, and loaded only when there is something to say */
async function textOf(batch: readonly ReachedPrice[]): Promise<string> {
  const { gameItemName } = await import('@/catalog/itemNames');
  const say = (key: string) => i18n.t(`aggregator.priceSubscriptions.${key}`);
  return batch.map(({ alert, price, starCodes }) => {
    const codes = starCodes.length ? `${say('starCodes')}：${nameList(starCodes)}` : say('noStarCodes');
    return `${gameItemName(alert.crop, i18n.language)} · ${say('targetReached')}：${say('price')} ${price} ${i18n.t('aggregator.currency')}\n${codes}`;
  }).join('\n\n');
}

/** Goes on for as long as the client is open, whichever page it shows */
export const usePriceAlertChecks = (): void => useSubscriptionCheck(prices);
