import { marketSource } from '@/types/config';
import { aggregatorWindowKey } from '@/market/listingRules';
import { useAppStore } from '@/stores/appStore';

type MarketEndpoint = 'shop_items' | 'vegetable_prices';

export function marketWindow(endpoint: MarketEndpoint, now = Date.now()) {
  const source = marketSource(useAppStore.getState().gameServer);
  return source + ':' + aggregatorWindowKey(endpoint, now, source);
}

export function captureMarketBatch(endpoint: MarketEndpoint, checkedAt: number) {
  const source = marketSource(useAppStore.getState().gameServer);
  const windowKey = aggregatorWindowKey(endpoint, checkedAt, source);
  let changed = false;
  const release = useAppStore.subscribe(state => {
    if (marketSource(state.gameServer) !== source) changed = true;
  });
  return {
    source,
    release,
    current: () => !changed && aggregatorWindowKey(endpoint, Date.now(), source) === windowKey,
  };
}
