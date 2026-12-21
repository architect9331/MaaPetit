import { aggregatorWindowKey } from '@/market/listingRules';
import { useAppStore } from '@/stores/appStore';

export function captureMarketBatch(endpoint: 'shop_items' | 'vegetable_prices', checkedAt: number) {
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
