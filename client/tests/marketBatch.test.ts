import { afterEach, expect, it, vi } from 'vitest';
import { captureMarketBatch } from '@/components/app/subscriptionNotifications/marketBatch';
import { useAggregatorItemSubscriptionNotifier } from '@/components/app/subscriptionNotifications/useAggregatorItemSubscriptionNotifier';
import { useAggregatorVegetablePriceSubscriptionNotifier } from '@/components/app/subscriptionNotifications/useAggregatorVegetablePriceSubscriptionNotifier';
import { aggregatorWindowKey } from '@/market/listingRules';

const store = vi.hoisted(() => {
  const listeners = new Set<(state: { aggregatorSource: string }) => void>();
  let aggregatorSource = 'cn';
  return {
    getState: () => ({ aggregatorSource }),
    subscribe(fn: (state: { aggregatorSource: string }) => void) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    change(source: string) {
      aggregatorSource = source;
      listeners.forEach(fn => fn({ aggregatorSource }));
    },
  };
});
vi.mock('@/stores/appStore', () => ({ useAppStore: store }));

it.each([['shop_items', '06'], ['vegetable_prices', '12'], ['vegetable_prices', '20']] as const)(
  'invalidates %s on a new market window or a source round trip', (endpoint, hour) => {
    const boundary = Date.parse(`2026-12-14T${hour}:00:00+08:00`);
    vi.useFakeTimers();
    vi.setSystemTime(boundary - 1000);
    const first = captureMarketBatch(endpoint, boundary - 1000);
    expect(first.current()).toBe(true);
    store.change('gameta_us');
    store.change('cn');
    expect(first.current()).toBe(false);
    first.release();
    const next = captureMarketBatch(endpoint, boundary - 1000);
    vi.setSystemTime(boundary + 1000);
    expect(next.current()).toBe(false);
    next.release();
  },
);

const host = vi.hoisted(() => ({
  request: vi.fn(),
  fetch: vi.fn(),
  cleanup: undefined as (() => void) | undefined,
}));
vi.mock('react', async importOriginal => ({
  ...await importOriginal<typeof import('react')>(),
  useRef: (current: unknown) => ({ current }),
  useEffect: (effect: () => () => void) => { host.cleanup = effect(); },
}));
vi.mock('@/utils/logger', () => ({ loggers: { app: { warn: vi.fn() } } }));
vi.mock('@/utils/paths', () => ({ isTauri: () => true }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: host.request }));
vi.mock('@/services/aggregatorService', async importOriginal => ({
  ...await importOriginal<typeof import('@/services/aggregatorService')>(),
  aggregatorFetch: host.fetch,
}));

afterEach(() => {
  host.cleanup?.();
  host.cleanup = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  store.change('cn');
});

const recipient = { id: 'one', type: 'customWebhook' };
const accepted = [{ ...recipient, status: 'accepted', success: true }];

function market(endpoint: 'shop_items' | 'vegetable_prices') {
  const shopping = endpoint === 'shop_items';
  const boundary = Date.parse(shopping ? '2026-12-14T06:00:00+08:00' : '2026-12-14T20:00:00+08:00');
  vi.useFakeTimers();
  vi.setSystemTime(boundary - 1000);
  const initial = shopping
    ? { id: 'due', itemName: '小麦', remindAt: boundary - 2000 }
    : { id: 'due', crop: '小麦' };
  const key = 'maapetit.aggregator.' + (shopping ? 'itemSubscriptions' : 'vegetablePriceSubscriptions');
  let saved = JSON.stringify([initial]);
  const write = vi.fn();
  vi.stubGlobal('localStorage', {
    getItem: (name: string) => name === key ? saved : null,
    setItem(name: string, value: string) {
      if (name === key) {
        saved = value;
        write(JSON.parse(value)[0]);
      }
    },
  });
  vi.stubGlobal('window', { setInterval, clearInterval, addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn() });
  vi.stubGlobal('document', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
  let number = 0;
  const submit = vi.fn().mockResolvedValue(accepted);
  host.request.mockImplementation(async (command, payload) => {
    if (command === 'begin_subscription_notification') {
      number++;
      return { token: 'token-' + number, requestId: 'request-' + number, recipients: [recipient] };
    }
    if (command === 'submit_subscription_notification') return submit(payload);
  });
  return {
    initial, write, submit, submittedAt: boundary - 1000,
    replace: (items: unknown[]) => { saved = JSON.stringify(items); },
    read: () => JSON.parse(saved)[0],
    cross: () => vi.setSystemTime(boundary + 1000),
    run: shopping ? useAggregatorItemSubscriptionNotifier : useAggregatorVegetablePriceSubscriptionNotifier,
    response: (price = 18) => ({
      stale: false, windowKey: aggregatorWindowKey(endpoint),
      data: { items: [{ id: 1, item_name: '小麦', crops_data: '小麦:' + price, star_code: 'AA11BB22' }] },
    }),
  };
}

const flush = () => vi.advanceTimersByTimeAsync(0);

for (const endpoint of ['shop_items', 'vegetable_prices'] as const) {
  it.each(['window', 'source round trip'])('%s invalidates an unfinished ' + endpoint + ' fetch and rechecks', async reason => {
    const m = market(endpoint);
    const old = Promise.withResolvers<ReturnType<typeof m.response>>();
    const fresh = Promise.withResolvers<ReturnType<typeof m.response>>();
    host.fetch.mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise);
    const stale = m.response();
    m.run();
    await flush();
    expect(host.fetch).toHaveBeenCalledTimes(1);
    if (reason === 'window') m.cross();
    else {
      store.change('gameta_us');
      store.change('cn');
    }
    old.resolve(stale);
    await flush();
    expect(host.fetch).toHaveBeenCalledTimes(2);
    expect(m.submit).not.toHaveBeenCalled();
    expect(m.write).not.toHaveBeenCalled();
    fresh.resolve(m.response(12));
    await flush();
    expect(m.submit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ token: 'token-2' }));
  });

  it(endpoint + ' drops already collected items when a later lookup crosses the boundary', async () => {
    const m = market(endpoint);
    const first = endpoint === 'shop_items'
      ? { ...m.initial, id: 'other', itemName: '土豆' }
      : { ...m.initial, id: 'other', crop: null };
    m.replace([m.initial, first]);
    const late = Promise.withResolvers<ReturnType<typeof m.response>>();
    host.fetch.mockResolvedValueOnce(m.response(24)).mockReturnValueOnce(late.promise)
      .mockResolvedValue({ stale: true, data: {} });
    m.run();
    await flush();
    expect(host.fetch).toHaveBeenCalledTimes(2);
    m.cross();
    late.resolve(m.response(12));
    await flush();
    expect(host.fetch).toHaveBeenCalledTimes(4);
    expect(m.submit).not.toHaveBeenCalled();
    expect(m.write).not.toHaveBeenCalled();
  });

  it.each(['delete', 'edit'])('%s during ' + endpoint + ' lookup discards the old result', async action => {
    const m = market(endpoint);
    const late = Promise.withResolvers<ReturnType<typeof m.response>>();
    host.fetch.mockReturnValueOnce(late.promise);
    m.run();
    await flush();
    const edited = endpoint === 'shop_items' ? { itemName: '土豆' } : { crop: null };
    m.replace(action === 'delete' ? [] : [{ ...m.initial, ...edited }]);
    late.resolve(m.response());
    await flush();
    expect(m.submit).not.toHaveBeenCalled();
    expect(m.write).not.toHaveBeenCalled();
  });

  it.each(['lost', 'partial'])('%s reply keeps ' + endpoint + ' protected after a source round trip', async outcome => {
    const m = market(endpoint);
    const receipt = Promise.withResolvers<unknown>();
    host.fetch.mockResolvedValue(m.response());
    m.submit.mockReturnValueOnce(receipt.promise);
    m.run();
    await flush();
    expect(m.read().pendingRequestId).toBe('request-1');
    store.change('gameta_us');
    store.change('cn');
    if (outcome === 'lost') receipt.reject(new Error('lost IPC'));
    else receipt.resolve([{ ...recipient, status: 'partial', success: false }]);
    await flush();
    expect(m.read().pendingRequestId).toBe('request-1');
    expect(m.submit).toHaveBeenCalledTimes(1);
  });

  it.each(['window', 'source'])('%s change during ' + endpoint + ' marker write rolls back before IPC', async reason => {
    const m = market(endpoint);
    host.fetch.mockResolvedValueOnce(m.response()).mockResolvedValueOnce({ stale: true, data: {} });
    m.write.mockImplementationOnce(reason === 'window' ? m.cross : () => store.change('gameta_us'));
    m.run();
    await flush();
    expect(m.write.mock.calls[0][0].pendingRequestId).toBe('request-1');
    expect(m.write.mock.calls[1][0]).toEqual(m.initial);
    expect(m.read()).toEqual(m.initial);
    expect(m.submit).not.toHaveBeenCalled();
    expect(host.fetch).toHaveBeenCalledTimes(2);
  });

  it(endpoint + ' settles a submitted request under its original source', async () => {
    const m = market(endpoint);
    const receipt = Promise.withResolvers<typeof accepted>();
    host.fetch.mockResolvedValueOnce(m.response(24)).mockResolvedValueOnce(m.response(12));
    m.submit.mockReturnValueOnce(receipt.promise);
    m.run();
    await flush();
    expect(m.read().pendingRequestId).toBe('request-1');
    expect(m.submit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ token: 'token-1' }));
    store.change('gameta_us');
    if (endpoint === 'shop_items') m.cross();
    receipt.resolve(accepted);
    await flush();
    expect(m.read().pendingRequestId).toBeUndefined();
    if (endpoint === 'shop_items') {
      expect(m.read().sentAt).toBe(m.submittedAt);
      expect(m.submit).toHaveBeenCalledTimes(1);
    } else {
      expect(m.write.mock.calls[1][0]).toMatchObject({ lastNotifiedPrice: 24, lastNotifiedWindow: aggregatorWindowKey(endpoint) });
      expect(host.fetch).toHaveBeenLastCalledWith(expect.objectContaining({ source: 'gameta_us' }));
      expect(m.submit).toHaveBeenCalledTimes(2);
      expect(m.read().lastNotifiedPrice).toBe(12);
    }
  });
}
