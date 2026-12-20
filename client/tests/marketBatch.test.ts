import { afterEach, expect, it, vi } from 'vitest';
import { captureMarketBatch } from '@/components/app/subscriptionNotifications/marketBatch';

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
afterEach(() => { vi.useRealTimers(); });

it.each([['shop_items', '06'], ['vegetable_prices', '20']] as const)(
  'invalidates %s on a new market window or a source round trip', (endpoint, hour) => {
    const boundary = Date.parse(`2026-12-14T${hour}:00:00+08:00`);
    vi.useFakeTimers();
    vi.setSystemTime(boundary - 1000);
    const first = captureMarketBatch(endpoint, Date.now());
    expect(first.current()).toBe(true);
    store.change('gameta_us');
    store.change('cn');
    expect(first.current()).toBe(false);
    first.release();
    const next = captureMarketBatch(endpoint, Date.now());
    vi.setSystemTime(boundary + 1000);
    expect(next.current()).toBe(false);
    next.release();
  },
);
