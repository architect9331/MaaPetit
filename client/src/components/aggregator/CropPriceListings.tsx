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
      const names = aligned ? columns : crops?.map(entry => entry.crop) ?? [];
      const byCrop = new Map<string, { id: string; price: number; control: ReactNode }[]>();
      const other: ReactNode[] = [];
      for (const record of writable ? listing.records : []) {
        const prices = vegetablePrices(record);
        const control = <div key={String(record.id)} data-vegetable-record={String(record.id)}>{actions(record)}</div>;
        if (prices.length === 1) {
          const name = prices[0].crop;
          const group = byCrop.get(name) ?? [];
          group.push({ id: String(record.id), price: prices[0].price, control });
          byCrop.set(name, group);
        } else {
          // Multi-crop tickets have one shared action target.
          other.push(control);
        }
      }
      return <article key={key} data-aggregator-card={card ? 'vegetable_price' : undefined}
        data-aggregator-list-row={!card ? 'vegetable_price' : undefined}
        className={cropLayout(view, writable)}>
        <div className="min-w-0 space-y-1">
          <dl className="grid grid-flow-col auto-cols-fr divide-x divide-border">
            {names.map(crop => {
              const entry = crops?.find(price => price.crop === crop);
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
                {offers && offers.length > 1 ? (
                  <dd className="flex flex-col items-center">
                    {offers.map(offer => (
                      <div key={offer.id} className="flex flex-wrap items-center justify-center gap-x-1">
                        <strong className="tabular-nums text-accent">{offer.price}</strong>
                        {offer.control}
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
                  {offers && <dd className="flex flex-wrap justify-center">{offers[0].control}</dd>}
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
