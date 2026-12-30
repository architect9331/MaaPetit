import { VirtualMarketRows } from './VirtualMarketRows';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { vegetablePrices } from '@/services/aggregatorService';
import type { AggregatorItem } from '@/market/contract';
import { AggregatorItemVisual } from './AggregatorItemVisual';
import { resolveAggregatorItemIcons } from './aggregatorIcons';
import { marketItemName } from './aggregatorLocale';
import { marketCardGrid, type AggregatorListing, type AggregatorViewMode } from './aggregatorUtils';

export function CropPriceListings({ listings, view, seller, note, season, writable, actions }: {
  writable: boolean;
  actions: (item: AggregatorItem) => ReactNode;
  season: readonly string[];
  listings: AggregatorListing[];
  view: AggregatorViewMode;
  seller: (listing: AggregatorListing) => ReactNode;
  note: (item: AggregatorItem, crops: AggregatorListing['crops']) => string;
}) {
  const { t, i18n } = useTranslation();
  const card = view === 'card';
  const present = listings.flatMap(row => row.crops?.map(entry => entry.crop) ?? []);
  // Keep seasonal columns stable even when a player reports only one price.
  const columns = [...new Set([...season, ...present])];
  const aligned = columns.length <= 3;
  return <VirtualMarketRows items={listings} card={card} gridClass={marketCardGrid}
    cardHeight={writable ? 142 : 110} render={listing => {
      const { key, item, crops } = listing;
      const message = note(item, crops);
      const names = aligned ? columns : [...new Set(crops?.map(entry => entry.crop))];
      const byCrop = new Map<string, ReactNode[]>();
      const other: ReactNode[] = [];
      for (const record of writable ? listing.records : []) {
        const prices = vegetablePrices(record);
        const control = <div key={String(record.id)} data-vegetable-record={String(record.id)}>{actions(record)}</div>;
        // Multi-crop tickets share one action target outside the individual quotes.
        if (prices.length !== 1) other.push(control);
        for (const { crop } of prices) {
          const group = byCrop.get(crop) ?? [];
          group.push(prices.length === 1 ? control : null);
          byCrop.set(crop, group);
        }
      }
      return <article key={key} data-aggregator-card={card ? 'vegetable_price' : undefined}
        data-aggregator-list-row={!card ? 'vegetable_price' : undefined}
        className={cropLayout(view, writable)}>
        <div className="min-w-0 space-y-1">
          <dl className="grid grid-flow-col auto-cols-fr divide-x divide-border">
            {names.map(crop => {
              const quotes = crops?.filter(price => price.crop === crop) ?? [];
              const entry = quotes[0];
              const pct = entry?.pct;
              const offers = byCrop.get(crop);
              const label = marketItemName(crop, i18n.language);
              return <div key={crop} className={card
                ? 'min-w-0 text-center'
                : 'min-w-0 flex flex-wrap items-center justify-center gap-x-1.5 px-1'}>
                <dt className={`flex items-center gap-1 min-w-0 justify-center text-body font-medium ${entry ? 'text-text-secondary' : 'text-text-muted'}`}
                  data-mp-tooltip={label}>
                  <AggregatorItemVisual language={i18n.language} variant="inline" icons={resolveAggregatorItemIcons('vegetable_price', crop)} />
                  <span className={card ? 'truncate' : 'sr-only @[1020px]:not-sr-only @[1020px]:truncate'}>{label}</span>
                </dt>
                {quotes.length > 1 ? (
                  <dd className="flex flex-col items-center">
                    {quotes.map((quote, index) => (
                      <div key={index} className="flex flex-wrap items-center justify-center gap-x-1">
                        <strong className="tabular-nums text-accent">{quote.price}</strong>
                        {quote.pct != null && <span className="text-caption">{quote.pct > 0 ? '+' : ''}{quote.pct}%</span>}
                        {offers?.[index]}
                      </div>
                    ))}
                  </dd>
                ) : <>
                  <dd className="flex items-baseline justify-center gap-1 tabular-nums shrink-0">
                    {entry ? <>
                      <strong className={card ? 'text-title text-accent' : 'text-reading text-accent'}>{entry.price}</strong>
                      <span className="sr-only">{t('aggregator.currency')}</span>
                      {pct != null && <span className={`text-caption ${pct > 0 ? 'text-success' : pct < 0 ? 'text-error' : 'text-text-muted'}`}>
                        {pct > 0 ? '+' : ''}{pct}%
                      </span>}
                    </> : <span className="text-text-muted">—</span>}
                  </dd>
                  {offers?.[0] && <dd className="flex flex-wrap justify-center">{offers[0]}</dd>}
                </>}
              </div>;
            })}
          </dl>
          {!crops?.length && typeof item.title === 'string' && <p className="text-body truncate" data-mp-tooltip={item.title}>{item.title}</p>}
          {other.length > 0 && <div className="flex flex-wrap justify-center">{other}</div>}
          {message && <p className="text-xs text-text-secondary break-words line-clamp-2" data-mp-tooltip={message}>{message}</p>}
        </div>
        <div className={card ? 'mt-auto' : 'min-w-0'}>{seller(listing)}</div>
      </article>;
    }} />;
}

export function cropLayout(view: AggregatorViewMode, writable: boolean) {
  if (view === 'card') return `mp-card p-3 flex flex-col gap-2 min-w-0 ${writable ? 'min-h-[142px]' : 'min-h-[110px]'}`;
  const columns = writable
    ? '@[740px]:grid-cols-[minmax(0,1fr)_minmax(260px,29%)]'
    : '@[540px]:grid-cols-[minmax(0,1fr)_minmax(180px,23%)]';
  return `grid ${columns} items-center gap-x-4 gap-y-1 px-3 py-1.5 min-h-[49px]`;
}
