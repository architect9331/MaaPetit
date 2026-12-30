import { Navigation } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { AggregatorChannel } from '@/catalog/listing';

/** 去聚合站搜一件东西；不写频道时是格连商店 */
export type SearchAggregator = (query: string, channel?: AggregatorChannel) => void;

/**
 * 去聚合站搜这件东西：花朵、家具、服饰和友邻手册里共用，和聚合站的拜访按钮同一种样式。
 * 格连商店卖的（种子、家具、服饰）在格连商店频道找；材料、果子和作物要写 `channel="consignment"`，在寄售物品频道找。
 */
export function ShopSearchButton({ name, onSearch, channel = 'shop' }: { name: string; onSearch: SearchAggregator; channel?: AggregatorChannel }) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      onClick={() => onSearch(name, channel)}
      data-shop-search={name}
      data-shop-channel={channel}
      data-mp-tooltip={name}
      aria-label={`${t('aggregator.shopSearch')} ${name}`}
      className="relative z-10 mp-btn mp-btn-xs shrink-0 text-accent"
    >
      <Navigation className="w-3 h-3 shrink-0" />
      <span>{t('aggregator.tabTitle')}</span>
    </button>
  );
}
