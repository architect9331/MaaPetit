import type { AggregatorItem } from '@/market/contract';
import type { AggregatorSource } from '@/types/config';
import { useTranslation } from 'react-i18next';
import { AggregatorItemVisual } from './AggregatorItemVisual';
import { resolveAggregatorItemIcons } from './aggregatorIcons';
import { getItemDisplayPrice, type AggregatorViewMode } from './aggregatorUtils';
import { CodeRows, SellerButton, useSellerCapacity, type CodeRenderer, type RandomVisitRenderer } from './SellerCodes';
import { ProductSellers, type SellerRenderer } from './ProductSellers';
import type { ReactNode } from 'react';

export function GlennShop({ items, source, view, nameOf, actions, renderCode, renderPreview, renderRandomVisit, renderSeller }: {
  renderSeller: SellerRenderer;
  renderRandomVisit: RandomVisitRenderer;
  renderPreview: CodeRenderer;
  items: AggregatorItem[];
  source: AggregatorSource;
  view: AggregatorViewMode;
  nameOf: (item: AggregatorItem) => string;
  actions: (item: AggregatorItem) => ReactNode;
  renderCode: CodeRenderer;
}) {
  const { t, i18n } = useTranslation();
  const card = view === 'card';
  const { listRef, capacity } = useSellerCapacity(card);
  // A text search returns seller records instead of catalog entries.
  const groups = new Map<string, AggregatorItem[]>();
  for (const item of items) {
    const id = String(item.id);
    const key = id.match(/^glenn-\d+-/)?.[0] ?? id;
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return <div ref={listRef} className={card
    ? 'grid grid-cols-[repeat(auto-fill,minmax(min(266px,100%),1fr))] gap-3 content-start'
    : 'mp-card divide-y divide-border shrink-0 @container'}>
    {Array.from(groups, ([key, records]) => {
      const item = records[0];
      const catalog = Boolean(item.gameta_catalog_item || item.codes);
      const price = getItemDisplayPrice(item);
      return <article key={key} data-aggregator-card={card ? 'shop' : undefined}
        data-aggregator-list-row={!card ? 'shop' : undefined}
        className={card
          ? 'mp-card p-3 flex flex-col gap-2' + (catalog ? '' : ' col-span-full')
          : 'flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-1.5'}>
        <div className="flex flex-1 items-center gap-3 min-w-0">
          <AggregatorItemVisual language={i18n.language} variant={card ? 'list' : 'compact'} icons={resolveAggregatorItemIcons('shop', item)} />
          <div className={card ? 'flex-1 min-w-0 space-y-1' : 'flex-1 min-w-0 @[560px]:flex items-center gap-4'}>
            <h3 className="font-semibold flex-1 min-w-0 truncate" data-mp-tooltip={nameOf(item)}>{nameOf(item)}</h3>
            <div className="flex flex-wrap items-baseline gap-x-3 text-body text-text-secondary tabular-nums">
              {price !== null && <span><strong className="text-accent">{price}</strong> {t('aggregator.currency')}</span>}
              {catalog && (item.seller_count != null || item.item_count != null) && <span>{t('aggregator.planetCount', { count: item.seller_count ?? item.item_count ?? 0 })}</span>}
            </div>
          </div>
          {card && item.codes && actions(item)}
        </div>
        <div className={card ? 'flex flex-wrap items-center gap-1' : 'flex flex-wrap items-center gap-1 w-full @[560px]:w-auto'}>
          {item.codes ? <ProductSellers item={item} card={card} capacity={capacity} renderSeller={renderSeller}
            renderCode={renderCode} renderPreview={renderPreview} renderRandomVisit={renderRandomVisit} /> : (catalog || !card) && <SellerButton key={source} capacity={capacity} records={records} card={card} source={source}
            renderCode={renderCode} renderPreview={renderPreview} renderRandomVisit={renderRandomVisit} />}
          {(!card || !item.codes) && actions(item)}
        </div>
        {card && !catalog && <div className="w-full"><CodeRows items={records} renderCode={renderCode} /></div>}
      </article>;
    })}
  </div>;
}
