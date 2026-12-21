import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { AggregatorItem } from '@/market/contract';
import { AggregatorItemVisual } from './AggregatorItemVisual';
import { resolveAggregatorItemIcons } from './aggregatorIcons';
import { marketItemName } from './aggregatorLocale';
import { marketCardGrid, type AggregatorListing, type AggregatorViewMode } from './aggregatorUtils';

export function CropPriceListings({ listings, view, seller, note }: {
  listings: AggregatorListing[];
  view: AggregatorViewMode;
  seller: (listing: AggregatorListing) => ReactNode;
  note: (item: AggregatorItem, crops: AggregatorListing['crops']) => string;
}) {
  const { t, i18n } = useTranslation();
  const card = view === 'card';
  return <div className={card ? marketCardGrid : 'mp-card divide-y divide-border shrink-0 @container'}>
    {listings.map(listing => {
      const { key, item, crops } = listing;
      const message = note(item, crops);
      const compare = (crops?.length ?? 0) > 1;
      return <article key={key} data-aggregator-card={card ? 'vegetable_price' : undefined}
        data-aggregator-list-row={!card ? 'vegetable_price' : undefined}
        className={card ? 'mp-card p-3 flex flex-col gap-2 min-w-0' : 'grid @[640px]:grid-cols-[minmax(0,1fr)_minmax(16rem,36%)] items-center gap-x-6 gap-y-2 px-3 py-2'}>
        <div className="min-w-0 space-y-1.5">
          <dl className={compare ? 'grid grid-flow-col auto-cols-fr divide-x divide-border' : undefined}>
            {crops?.map(({ crop, price, pct }) => (
              <div key={crop} className={compare
                ? 'min-w-0 px-1 text-center space-y-1'
                : 'flex items-center justify-between gap-2'}>
                <dt className={`flex items-center gap-1 min-w-0 font-semibold ${compare ? 'justify-center text-body' : ''}`}>
                  <AggregatorItemVisual language={i18n.language} variant="inline" icons={resolveAggregatorItemIcons('vegetable_price', crop)} />
                  <span className="truncate" data-mp-tooltip={marketItemName(crop, i18n.language)}>{marketItemName(crop, i18n.language)}</span>
                </dt>
                <dd className={`flex items-center gap-1 tabular-nums shrink-0 ${compare ? 'flex-col' : ''}`}>
                  <strong className="text-title font-bold text-accent">{price}</strong>
                  <span className={compare ? 'sr-only' : 'text-caption text-text-muted'}>{t('aggregator.currency')}</span>
                  {pct != null && <span className={`text-caption ${pct > 0 ? 'text-success' : pct < 0 ? 'text-error' : 'text-text-muted'}`}>
                    {pct > 0 ? '+' : ''}{pct}%
                  </span>}
                </dd>
              </div>
            ))}
          </dl>
          {message && <p className="text-xs text-text-secondary break-words line-clamp-2" data-mp-tooltip={message}>{message}</p>}
        </div>
        <div className={card ? 'mt-auto' : undefined}>{seller(listing)}</div>
      </article>;
    })}
  </div>;
}
