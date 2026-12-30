import { afterEach, describe, expect, it, vi } from 'vitest';
import { aggregatorWindowKey } from '../src/services/aggregatorService';
import {
  addAggregatorVegetablePriceSubscription,
  buildAggregatorVegetablePriceAlertText,
  dispatchAggregatorVegetablePriceSubscriptions,
  findAggregatorVegetablePriceAlerts,
  loadAggregatorVegetablePriceSubscriptions,
  MAX_PRICE_ALERTS_PER_MESSAGE,
  MAX_STAR_CODES_PER_PRICE_ALERT,
  persistVegetablePriceDispatch,
  retryVegetablePriceSettlement,
  sanitizeAggregatorVegetablePriceSubscriptions,
  selectAggregatorVegetablePriceAlertBatch,
  saveAggregatorVegetablePriceSubscriptions,
} from '@/aggregator/aggregatorVegetablePriceSubscriptions';

afterEach(() => vi.unstubAllGlobals());

describe('aggregator vegetable price subscriptions', () => {
  it('adds one subscription per crop without an arbitrary cap', () => {
    const crop = addAggregatorVegetablePriceSubscription([], '小麦');
    expect(crop.status).toBe('added');
    expect(addAggregatorVegetablePriceSubscription(crop.subscriptions, '小麦').status).toBe('duplicate');
    expect(addAggregatorVegetablePriceSubscription(crop.subscriptions, 'unknown').status).toBe('invalid');
    const crops = ['小麦', '辣椒', '水稻', '番茄', '菠萝', '卷心菜', '玉米', '土豆', '甜瓜', '胡萝卜'];
    const full = crops.map((name, index) => ({ id: String(index), crop: name, target: 24 }));
    expect(addAggregatorVegetablePriceSubscription(full, '蓝莓').subscriptions).toHaveLength(11);
  });

  it('sanitizes saved scopes and contains local storage failures', () => {
    expect(sanitizeAggregatorVegetablePriceSubscriptions([
      { id: 'one', crop: '小麦' },
      { id: 'duplicate', crop: '小麦', target: 18 },
      { id: 'bad', crop: 'unknown' },
      { id: 'all', crop: null },
    ])).toEqual([{ id: 'one', crop: '小麦', target: 24 }]);
    vi.stubGlobal('localStorage', { getItem: () => '{bad', setItem: () => { throw new Error('blocked'); } });
    expect(loadAggregatorVegetablePriceSubscriptions()).toEqual([]);
    expect(saveAggregatorVegetablePriceSubscriptions([{ id: 'one', crop: '小麦', target: 24 }])).toBe(false);
  });

  it('accepts only numeric last-notified prices from stored data', () => {
    const subscriptions = sanitizeAggregatorVegetablePriceSubscriptions([
      { id: 'null', crop: '小麦', target: 18, lastNotifiedPrice: null },
      { id: 'empty', crop: '辣椒', target: 18, lastNotifiedPrice: '' },
      { id: 'false', crop: '水稻', target: 18, lastNotifiedPrice: false },
      { id: 'valid', crop: '番茄', target: 18, lastNotifiedPrice: 24 },
    ]);

    expect(subscriptions.slice(0, 3).every((subscription) => !('lastNotifiedPrice' in subscription))).toBe(true);
    expect(subscriptions[3].lastNotifiedPrice).toBe(24);
  });

  it('finds the maximum for each selected crop and limits unique star codes', () => {
    const subscriptions = [
      { id: 'wheat', crop: '小麦', target: 18 },
      { id: 'tomato', crop: '番茄', target: 18 },
    ] as const;
    const items = [
      { id: 1, star_code: 'AB12CD34', crops_data: '小麦:24,番茄:48' },
      { id: 2, star_code: 'EF56GH78', crops_data: '小麦:18,胡萝卜:48' },
      { id: 3, star_code: 'JK12LM34', crops_data: '草莓:47' },
      { id: 4, star_code: 'NO56PQ78', status: 'sold_out', crops_data: '番茄:48' },
      { id: 5, star_code: 'invalid', crops_data: '胡萝卜:48' },
      { id: 6, star_code: 'ST12UV34', crops_data: '小麦:24,番茄:48' },
      { id: 7, star_code: 'WX56YZ78', crops_data: '小麦:24,番茄:48' },
    ] as const;
    const alerts = findAggregatorVegetablePriceAlerts(subscriptions, items as never, Date.parse('2026-12-14T13:00:00+08:00'));
    expect(alerts).toHaveLength(2);
    expect(alerts[0]).toMatchObject({ subscription: { id: 'wheat' }, price: 24, crops: ['小麦'], starCodes: ['AB12CD34', 'ST12UV34', 'WX56YZ78'] });
    expect(alerts[1]).toMatchObject({ subscription: { id: 'tomato' }, price: 48, crops: ['番茄'], starCodes: ['AB12CD34', 'ST12UV34', 'WX56YZ78'] });
    expect(MAX_STAR_CODES_PER_PRICE_ALERT).toBe(3);
  });

  it('falls back to starCode when star_code is empty', () => {
    const alerts = findAggregatorVegetablePriceAlerts(
      [{ id: 'wheat', crop: '小麦', target: 18 }],
      [{ id: 1, star_code: '', starCode: 'AB12CD34', crops_data: '小麦:24' }] as never,
      Date.parse('2026-12-14T13:00:00+08:00'),
    );
    expect(alerts[0]?.starCodes).toEqual(['AB12CD34']);
  });

  it('sends once per window and waits for the target again in the next window', () => {
    const now = Date.parse('2026-12-14T13:00:00+08:00');
    const subscription = { id: 'wheat', crop: '小麦', target: 18, lastNotifiedWindow: aggregatorWindowKey('vegetable_prices', now), lastNotifiedPrice: 18 };
    expect(findAggregatorVegetablePriceAlerts([subscription], [{ id: 1, crops_data: '小麦:18' }] as never, now)).toEqual([]);
    expect(findAggregatorVegetablePriceAlerts([subscription], [{ id: 1, crops_data: '小麦:24' }] as never, now)).toHaveLength(0);
    expect(findAggregatorVegetablePriceAlerts([subscription], [{ id: 1, crops_data: '小麦:18' }] as never, Date.parse('2026-12-14T20:30:00+08:00'))).toHaveLength(1);
  });

  it('keeps alert messages to a bounded number of scopes and codes', () => {
    const now = Date.parse('2026-12-14T13:00:00+08:00');
    const subscriptions = Array.from({ length: MAX_PRICE_ALERTS_PER_MESSAGE + 1 }, (_, index) => ({ id: `id-${index}`, crop: '小麦', target: 18 }));
    const alerts = subscriptions.map((subscription) => ({
      subscription,
      windowKey: aggregatorWindowKey('vegetable_prices', now),
      price: 24,
      crops: ['小麦'],
      starCodes: ['AB12CD34', 'EF56GH78', 'JK12LM34', 'NO56PQ78'],
    }));
    const content = buildAggregatorVegetablePriceAlertText(alerts, {
      targetReached: 'new high', price: 'price', starCodes: 'codes', noStarCodes: 'none', currency: 'coins',
    });
    expect(content.split('new high')).toHaveLength(MAX_PRICE_ALERTS_PER_MESSAGE + 1);
    expect(content).not.toContain('NO56PQ78');
  });

  it('removes deleted subscriptions before selecting a message batch', () => {
    const crops = ['小麦', '辣椒', '水稻', '番茄', '菠萝', '卷心菜'];
    const subscriptions = crops.map((crop, index) => ({ id: `id-${index}`, crop, target: 24 }));
    const alerts = subscriptions.map((subscription) => ({
      subscription,
      windowKey: 'window',
      price: 24,
      crops: [subscription.crop],
      starCodes: [],
    }));

    const oneRemoved = selectAggregatorVegetablePriceAlertBatch(alerts.slice(0, 2), subscriptions.slice(1, 2));
    expect(oneRemoved.batch.map((alert) => alert.subscription.id)).toEqual(['id-1']);
    expect(oneRemoved.hasMore).toBe(false);

    const refillBatch = selectAggregatorVegetablePriceAlertBatch(alerts, subscriptions.slice(1));
    expect(refillBatch.batch.map((alert) => alert.subscription.id)).toEqual(['id-1', 'id-2', 'id-3', 'id-4', 'id-5']);
    expect(refillBatch.hasMore).toBe(false);

    const fullBatch = selectAggregatorVegetablePriceAlertBatch(alerts, subscriptions);
    expect(fullBatch.batch).toHaveLength(MAX_PRICE_ALERTS_PER_MESSAGE);
    expect(fullBatch.hasMore).toBe(true);
  });

  it('does not repeat the crop name in a single-crop alert', () => {
    const content = buildAggregatorVegetablePriceAlertText([{
      subscription: { id: 'wheat', crop: '小麦', target: 18 },
      windowKey: 'window',
      price: 24,
      crops: ['小麦'],
      starCodes: [],
    }], {
      targetReached: 'highest price', price: 'price', starCodes: 'codes', noStarCodes: 'none', currency: 'coins',
    });

    expect(content).toContain('小麦 · highest price：price 24 coins');
    expect(content).not.toContain('highest price：小麦');
  });

  it.each(['network', 'stale', 'window'])('skips the entire snapshot on %s failure', async failure => {
    const checkedAt = Date.now();
    const subscriptions = [{ id: 'one', crop: '小麦', target: 18 }, { id: 'two', crop: '番茄', target: 24 }];
    const fetch = vi.fn(async () => {
      if (failure === 'network') throw new Error('offline');
      return { items: [{ id: 1, crops_data: '小麦:24,番茄:48' }], stale: failure === 'stale',
        windowKey: failure === 'window' ? 'old' : aggregatorWindowKey('vegetable_prices', checkedAt) };
    });
    const send = vi.fn();
    const result = await dispatchAggregatorVegetablePriceSubscriptions(subscriptions, checkedAt,
      fetch, send, () => '', () => subscriptions);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
    expect(result.hadFailures).toBe(true);
  });

  it.each([true, false])('supplements only uncovered crops after a capped scan (stale=%s)', async stale => {
    const now = Date.now();
    const windowKey = aggregatorWindowKey('vegetable_prices', now);
    const subscriptions = [{ id: 'one', crop: '小麦', target: 18 }, { id: 'two', crop: '番茄', target: 24 }];
    const fetch = vi.fn(async (crop?: string) => crop
      ? { items: [{ id: 2, crops_data: '小麦:24' }], stale, windowKey }
      : { items: [{ id: 1, crops_data: '番茄:48' }], truncated: true, windowKey });
    const result = await dispatchAggregatorVegetablePriceSubscriptions(subscriptions, now,
      fetch, async () => true, () => '', () => subscriptions);
    expect(fetch.mock.calls).toEqual([[], ['小麦']]);
    expect(result.delivered.map(alert => alert.price)).toEqual(stale ? [48] : [48, 24]);
    expect(result.hadFailures).toBe(stale);
  });

  it('refills the batch when subscriptions are deleted mid-flight and marks retry when delivery fails', async () => {
    const checkedAt = Date.parse('2026-12-14T13:00:00+08:00');
    const windowKey = aggregatorWindowKey('vegetable_prices', checkedAt);
    const crops = ['小麦', '辣椒', '水稻', '番茄', '菠萝', '卷心菜'];
    const initial = crops.map((crop, index) => ({ id: `id-${index}`, crop, target: 24 }));
    let latest = [...initial];

    const refill = await dispatchAggregatorVegetablePriceSubscriptions(
      initial,
      checkedAt,
      async () => {
        latest = initial.slice(1);
        return { items: crops.map((crop, id) => ({ id, crops_data: crop + ':24' })), stale: false, windowKey };
      },
      async () => true,
      (alerts) => alerts.map((alert) => alert.subscription.id).join(','),
      () => latest,
    );

    expect(refill.delivered.map((alert) => alert.subscription.id)).toEqual(['id-1', 'id-2', 'id-3', 'id-4', 'id-5']);
    expect(refill.hasMore).toBe(false);
    expect(refill.sendFailed).toBe(false);

    const failed = await dispatchAggregatorVegetablePriceSubscriptions(
      initial.slice(0, 1),
      checkedAt,
      async () => ({ items: [{ id: 1, crops_data: '小麦:24' }] as never, stale: false, windowKey }),
      async () => false,
      (alerts) => alerts.map((alert) => alert.subscription.id).join(','),
      () => initial.slice(0, 1),
    );

    expect(failed.delivered).toEqual([]);
    expect(failed.sendFailed).toBe(true);
    expect(failed.hasMore).toBe(true);
  });

  it('returns an accepted price for persistence when the view unmounts during delivery', async () => {
    const checkedAt = Date.parse('2026-12-14T12:01:00+08:00');
    const subscription = { id: 'wheat', crop: '小麦', target: 18 };
    let active = true;
    const result = await dispatchAggregatorVegetablePriceSubscriptions(
      [subscription],
      checkedAt,
      async () => ({
        items: [{ id: 1, crops_data: '小麦:24' }] as never,
        stale: false,
        windowKey: aggregatorWindowKey('vegetable_prices', checkedAt),
      }),
      async () => { active = false; return true; },
      () => 'notice',
      () => [subscription],
      { isActive: () => active },
    );
    expect(result.delivered).toMatchObject([{ subscription, price: 24 }]);
  });

  it('skips polling after a successful alert until the next window', async () => {
    const checkedAt = Date.parse('2026-12-14T13:00:00+08:00');
    const windowKey = aggregatorWindowKey('vegetable_prices', checkedAt);
    const subscription = { id: 'wheat', crop: '小麦', target: 18, lastNotifiedWindow: windowKey, lastNotifiedPrice: 23 };
    const sendAlert = vi.fn(async () => true);

    const lower = await dispatchAggregatorVegetablePriceSubscriptions(
      [subscription],
      checkedAt,
      async () => ({ items: [{ id: 1, crops_data: '小麦:20' }] as never, stale: false, windowKey }),
      sendAlert,
      () => 'body',
      () => [subscription],
    );
    expect(lower.delivered).toEqual([]);
    expect(sendAlert).not.toHaveBeenCalled();

    for (const price of [23, 24]) {
      const result = await dispatchAggregatorVegetablePriceSubscriptions(
        [subscription], checkedAt,
        async () => ({ items: [{ id: 1, crops_data: '小麦:' + price }] as never, windowKey }),
        sendAlert, () => 'body', () => [subscription],
      );
      expect(result.delivered.map(alert => alert.price)).toEqual([]);
    }

    const nextWindowAt = Date.parse('2026-12-14T20:30:00+08:00');
    const nextWindowKey = aggregatorWindowKey('vegetable_prices', nextWindowAt);
    const nextWindow = await dispatchAggregatorVegetablePriceSubscriptions(
      [subscription],
      nextWindowAt,
      async () => ({ items: [{ id: 2, crops_data: '小麦:20' }] as never, stale: false, windowKey: nextWindowKey }),
      sendAlert,
      () => 'body',
      () => [subscription],
    );
    expect(nextWindow.delivered).toHaveLength(1);
    expect(nextWindow.delivered[0].price).toBe(20);
  });

  it('preserves international gameta star codes, supports all 17 crops, and localizes alert bodies', () => {
    for (const extraCrop of ['大蒜', '火龙果', '百香果', '蓝莓']) {
      expect(addAggregatorVegetablePriceSubscription([], extraCrop).status).toBe('added');
    }
    const now = Date.parse('2026-12-14T13:00:00+08:00');
    const subscriptions = [
      { id: 'blueberry', crop: '蓝莓', target: 18 },
      { id: 'tomato', crop: '番茄', target: 18 },
    ] as const;
    const items = [
      { id: 'gm-1', star_code: 'ASIA-XCRREENR', crops_data: '蓝莓:46,番茄:48' },
      { id: 'gm-2', star_code: ' us-abcd1234 ', crops_data: '番茄:48' },
      { id: 'gm-3', star_code: 'invalid', crops_data: '番茄:48' },
      { id: 'gm-4', star_code: '12345678', crops_data: '番茄:48' },
    ] as const;
    const alerts = findAggregatorVegetablePriceAlerts(subscriptions, items as never, now);
    expect(alerts).toHaveLength(2);
    expect(alerts[0]).toMatchObject({ subscription: { id: 'blueberry' }, price: 46, starCodes: ['ASIA-XCRREENR'] });
    expect(alerts[1]).toMatchObject({ subscription: { id: 'tomato' }, price: 48, crops: ['番茄'], starCodes: ['ASIA-XCRREENR', 'US-ABCD1234'] });

    const names: Record<string, string> = { '蓝莓': 'Việt Quất', '番茄': 'Cà Chua' };
    const text = buildAggregatorVegetablePriceAlertText(alerts, {
      targetReached: 'Giá cao mới',
      price: 'Giá',
      starCodes: 'Mã sao',
      noStarCodes: 'Chưa có mã sao',
      currency: 'xu',
      formatCropName: (crop) => names[crop] ?? crop,
      listSeparator: ', ',
    });
    expect(text).toContain('Việt Quất · Giá cao mới：Giá 46 xu');
    expect(text).toContain('Cà Chua · Giá cao mới：Giá 48 xu');
    expect(text).toContain('ASIA-XCRREENR, US-ABCD1234');
    expect(text).not.toContain('ASIAXCRR');
    expect(text).not.toContain('蓝莓');
    expect(text).not.toContain('番茄');
  });
});

it('keeps a price high after an uncertain send and restores the previous high after a refusal', async () => {
  const stored = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => { stored.set(key, value); },
  });
  const crop = { id: 'watch', crop: '小麦', target: 11 };
  const now = Date.parse('2026-12-14T09:00:00+08:00');
  const prices = (price: number) => findAggregatorVegetablePriceAlerts(loadAggregatorVegetablePriceSubscriptions(),
    [{ id: 1, related_name: crop.crop, related_value: price }], now);
  saveAggregatorVegetablePriceSubscriptions([crop]);
  const first = prices(11);
  let checks = 0;
  const stale = vi.fn(async () => true);
  expect(await persistVegetablePriceDispatch(first, 'stale', stale, () => ++checks === 1)).toBe(false);
  expect(stale).not.toHaveBeenCalled();
  expect(loadAggregatorVegetablePriceSubscriptions()[0].pendingRequestId).toBeUndefined();
  expect(first).toHaveLength(1);
  expect(await persistVegetablePriceDispatch(first, 'one', async () => 'unconfirmed')).toBe('unconfirmed');
  expect(loadAggregatorVegetablePriceSubscriptions()[0]).toMatchObject({ pendingRequestId: 'one', lastNotifiedPrice: 11 });
  expect(prices(11)).toHaveLength(0);
  expect(findAggregatorVegetablePriceAlerts(loadAggregatorVegetablePriceSubscriptions(),
    [{ id: 1, related_name: crop.crop, related_value: 11 }], now, 'gameta_us')).toHaveLength(1);
  expect(prices(12)).toHaveLength(0);
  const higher = findAggregatorVegetablePriceAlerts(loadAggregatorVegetablePriceSubscriptions(),
    [{ id: 1, related_name: crop.crop, related_value: 12 }], now, 'gameta_us');
  expect(higher).toHaveLength(1);
  expect(await persistVegetablePriceDispatch(higher, 'two', async () => false)).toBe(false);
  expect(loadAggregatorVegetablePriceSubscriptions()[0]).toMatchObject({ pendingRequestId: 'one', lastNotifiedPrice: 11 });
  expect(prices(12)).toHaveLength(0);
});

it('keeps uncertain price alerts out of both the delivered and failed sets', async () => {
  const subscriptions = [{ id: 'watch', crop: '小麦', target: 11 }];
  const now = Date.parse('2026-12-14T09:00:00+08:00');
  const result = await dispatchAggregatorVegetablePriceSubscriptions(
    subscriptions, now,
    async () => ({
      items: [{ id: 1, crops_data: '小麦:17' }],
      windowKey: aggregatorWindowKey('vegetable_prices', now),
    }),
    async () => 'unconfirmed', () => 'message', () => subscriptions,
  );
  expect(result).toEqual({ delivered: [], hadFailures: false, hasMore: false, sendFailed: false, unconfirmed: true });
});

it('retries a declined price settlement after a storage failure without replacing a newer request', async () => {
  let saved = JSON.stringify([{ id: 'price', crop: '小麦', target: 18 }]);
  const write = vi.fn((_key: string, value: string) => { saved = value; });
  vi.stubGlobal('localStorage', { getItem: () => saved, setItem: write });
  const now = Date.parse('2026-12-14T09:00:00+08:00');
  const alerts = findAggregatorVegetablePriceAlerts(
    loadAggregatorVegetablePriceSubscriptions(), [{ id: 1, crops_data: '小麦:18' }], now,
  );
  expect(await persistVegetablePriceDispatch(alerts, 'old', async () => {
    write.mockImplementationOnce(() => { throw new Error('quota'); });
    return false;
  })).toBe(false);
  expect(loadAggregatorVegetablePriceSubscriptions()[0].pendingRequestId).toBe('old');
  const newer = { ...loadAggregatorVegetablePriceSubscriptions()[0], pendingRequestId: 'new', lastNotifiedPrice: 20 };
  saved = JSON.stringify([newer]);
  expect(retryVegetablePriceSettlement()).toBe(true);
  expect(loadAggregatorVegetablePriceSubscriptions()).toEqual([newer]);
});

it('accepts equality and higher prices, rejects bad targets and drops an alert edited during lookup', () => {
  const watch = { id: 'target', crop: '土豆', target: 45 };
  const alerts = (price: number) => findAggregatorVegetablePriceAlerts([watch], [{ id: 1, crops_data: '土豆:' + price }]);
  expect(alerts(44)).toHaveLength(0);
  expect(alerts(45)).toHaveLength(1);
  expect(alerts(46)).toHaveLength(1);
  expect(selectAggregatorVegetablePriceAlertBatch(alerts(46), [{ ...watch, target: 48 }]).batch).toEqual([]);
  for (const target of [11, 45.1, 49, '45']) {
    expect(sanitizeAggregatorVegetablePriceSubscriptions([{ ...watch, target }])).toEqual([]);
  }
});

it('remembers the target across market switches and skips the lookup on return', async () => {
  let saved = JSON.stringify([{ id: 'wheat', crop: '小麦', target: 20 }]);
  vi.stubGlobal('localStorage', { getItem: () => saved, setItem: (_: string, value: string) => { saved = value; } });
  const now = Date.parse('2026-12-14T09:00:00+08:00');
  for (const source of ['cn', 'gameta_us'] as const) {
    const alerts = findAggregatorVegetablePriceAlerts(loadAggregatorVegetablePriceSubscriptions(),
      [{ id: 1, crops_data: '小麦:21' }], now, source);
    expect(alerts).toHaveLength(1);
    await persistVegetablePriceDispatch(alerts, source, async () => true);
  }
  const lookup = vi.fn();
  await dispatchAggregatorVegetablePriceSubscriptions(loadAggregatorVegetablePriceSubscriptions(), now,
    lookup, vi.fn(), () => '', loadAggregatorVegetablePriceSubscriptions);
  expect(lookup).not.toHaveBeenCalled();
});
