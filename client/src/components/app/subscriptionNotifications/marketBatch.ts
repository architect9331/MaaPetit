import { aggregatorWindowKey } from '@/market/listingRules';
import { useAppStore } from '@/stores/appStore';

type MarketEndpoint = 'shop_items' | 'vegetable_prices';

export function marketWindow(endpoint: MarketEndpoint, now = Date.now()) {
  return useAppStore.getState().aggregatorSource + ':' + aggregatorWindowKey(endpoint, now);
}

export function captureMarketBatch(endpoint: MarketEndpoint, checkedAt: number) {
  const source = useAppStore.getState().aggregatorSource;
  const windowKey = aggregatorWindowKey(endpoint, checkedAt);
  let changed = false;
  const release = useAppStore.subscribe(state => {
    if (state.aggregatorSource !== source) changed = true;
  });
  return {
    source,
    release,
    current: () => !changed && aggregatorWindowKey(endpoint) === windowKey,
  };
}
