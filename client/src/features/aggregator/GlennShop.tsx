import { getItemDisplayPrice, type AggregatorItem } from '@/catalog/listing';
import type { AggregatorSource } from '@/catalog/aggregatorSource';
import { useTranslation } from 'react-i18next';
import { AggregatorItemVisual } from './AggregatorItemVisual';
import { listingIcons } from './listingIcons';
import { shopCardGrid } from './cardGrid';
import type { AggregatorViewMode } from '@/records/aggregator/store';
import { SellerButton, type CodeRenderer, type SellerRenderer, type SellerCache } from './SellerCodes';
import { useState, type ReactNode } from 'react';
import { VirtualRows } from '@/components/ui/VirtualRows';

export function GlennShop({ items, source, view, nameOf, actions, renderCode, renderSeller, loadMore }: {
  loadMore?: () => void;
  renderSeller: SellerRenderer;
  items: AggregatorItem[];
  source: AggregatorSource;
  view: AggregatorViewMode;
  nameOf: (item: AggregatorItem) => string;
  actions: (item: AggregatorItem) => ReactNode;
  renderCode: CodeRenderer;
}) {
  const { t, i18n } = useTranslation();
  const card = view === 'card';
  const [cache] = useState<SellerCache>(() => new Map());
  return <VirtualRows gridClass={shopCardGrid} cardHeight={124} items={items} card={card} loadMore={loadMore} render={item => {
    const price = getItemDisplayPrice(item);
    return <article key={item.id ?? item.item_name} data-aggregator-card={card ? 'shop' : undefined}
      data-aggregator-list-row={!card ? 'shop' : undefined}
      className={shopLayout(view)}>
      <div className={`flex items-center gap-2 min-w-0 ${card ? 'flex-1 min-h-[50px]' : 'flex-[1_1_220px] min-h-9'}`}>
        <AggregatorItemVisual language={i18n.language} variant={card ? 'list' : 'compact'} icons={listingIcons('shop', item)} />
        <div className={card ? 'flex-1 min-w-0 flex flex-col gap-1' : 'flex-1 min-w-0 flex items-center gap-3'}>
          <h3 className="font-semibold flex-1 min-w-0 truncate" data-mp-tooltip={nameOf(item)}>{nameOf(item)}</h3>
          {price !== null && <span className="shrink-0 whitespace-nowrap text-caption text-text-secondary tabular-nums">
            <strong className="text-accent">{price}</strong> {t('aggregator.currency')}
          </span>}
        </div>
        {card && actions(item)}
      </div>
      <div className={card ? 'min-w-0 -mx-1' : 'flex flex-wrap items-center gap-2 min-w-0 w-[458px] max-w-full ms-auto'}>
        <SellerButton cache={cache} key={source} item={item} itemName={nameOf(item)}
          source={source} renderSeller={renderSeller} renderCode={renderCode} />
        {!card && actions(item)}
      </div>
    </article>;
  }} />;
}

export function shopLayout(view: AggregatorViewMode) {
  return view === 'card'
    ? 'mp-card min-w-0 p-3 flex flex-col gap-3'
    : 'flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-1.5';
}
