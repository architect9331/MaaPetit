import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { AggregatorItem } from '@/market/contract';
import { AggregatorItemVisual } from './AggregatorItemVisual';
import { resolveAggregatorItemIcons } from './aggregatorIcons';
import { marketItemName } from './aggregatorLocale';
import type { AggregatorListing, AggregatorViewMode } from './aggregatorUtils';

export function CropPriceListings({ listings, view, identity }: {
  listings: AggregatorListing[];
  view: AggregatorViewMode;
  identity: (item: AggregatorItem) => ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const card = view === 'card';
  return <div className={card
    ? 'grid grid-cols-[repeat(auto-fill,minmax(min(266px,100%),1fr))] gap-3 content-start'
    : 'mp-card divide-y divide-border shrink-0 @container'}>
    {listings.map(({ key, item, crops }) => (
      <article key={key} className={card ? 'mp-card p-3 flex flex-col gap-3' : 'grid @[640px]:grid-cols-[1fr_16rem] items-center gap-2 px-3 py-2'}>
        <div className="flex items-center gap-2">
          <dl className="grid flex-1 grid-cols-[repeat(auto-fit,minmax(min(64px,100%),1fr))] gap-2">
            {crops?.map(({ crop, price }) => (
              <div key={crop}>
                <dt className="flex items-center gap-1 text-text-secondary text-body">
                  <AggregatorItemVisual language={i18n.language} variant="inline" icons={resolveAggregatorItemIcons('vegetable_price', crop)} />
                  <span className="truncate">{marketItemName(crop, i18n.language)}</span>
                </dt>
                <dd className="font-semibold tabular-nums text-accent">
                  {price} <span className="text-caption text-text-muted font-normal">{t('aggregator.currency')}</span>
                </dd>
              </div>
            ))}
          </dl>
          {item.notes && <span className="text-body font-semibold tabular-nums">{item.notes}</span>}
        </div>
        <div className={card ? "mt-auto" : undefined}>{identity(item)}</div>
      </article>
    ))}
  </div>;
}
