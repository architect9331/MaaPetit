import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown } from 'lucide-react';
import type { AggregatorItem } from '@/market/contract';
import type { AggregatorSource } from '@/types/config';
import { AnchoredPopover } from '../ui/AnchoredPopover';
import { AggregatorItemVisual } from './AggregatorItemVisual';
import { resolveAggregatorItemIcons } from './aggregatorIcons';
import { getAggregatorErrorKey, getItemDisplayPrice, getItemStarCode, type AggregatorViewMode } from './aggregatorUtils';
import { useAggregatorFeed } from './useAggregatorFeed';

type CodeRenderer = (code: string) => ReactNode;

function CodeRows({ items, renderCode }: { items: AggregatorItem[]; renderCode: CodeRenderer }) {
  const { t } = useTranslation();
  const codes = [...new Set(items.map(getItemStarCode).filter(Boolean))];
  if (!codes.length) return <span className="text-text-muted">{t('aggregator.noCode')}</span>;
  return <div className="grid grid-cols-[repeat(auto-fit,minmax(min(132px,100%),1fr))] gap-2">
    {codes.map(code => <div key={code} className="flex flex-wrap items-center gap-1">{renderCode(code)}</div>)}
  </div>;
}

function SellerCodes({ id, source, renderCode }: {
  id: string;
  source: AggregatorSource;
  renderCode: CodeRenderer;
}) {
  const { t } = useTranslation();
  // The proxy ranks exact IDs first, then may include other substring matches.
  const request = useMemo(() => ({
    endpoint: 'shop_items' as const, source, search: '#' + id, page: 1, limit: 30,
  }), [id, source]);
  const feed = useAggregatorFeed(request);
  if (feed.error) return <div role="alert">
    {t(getAggregatorErrorKey(feed.error))}
    <button className="mp-btn mp-btn-sm" onClick={() => void feed.load(true)}>{t('aggregator.retrySync')}</button>
  </div>;
  if (feed.loading || feed.responseMatchesRequest === false) return <span role="status">{t('common.loading')}</span>;
  const items = feed.response?.data.items.filter(item => String(item.id).startsWith('glenn-' + id + '-')) ?? [];
  return <CodeRows items={items} renderCode={renderCode} />;
}

function SellerButton({ item, source, renderCode }: {
  item: AggregatorItem;
  source: AggregatorSource;
  renderCode: CodeRenderer;
}) {
  const { t } = useTranslation();
  const anchorRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return <>
    <button ref={anchorRef} type="button" className="mp-btn mp-btn-sm mr-auto" aria-haspopup="dialog"
      aria-expanded={open} onClick={() => setOpen(!open)}>
      {t('aggregator.viewSellers')}<ChevronDown size={14} className={open ? 'rotate-180' : undefined} />
    </button>
    {open && <AnchoredPopover anchorRef={anchorRef} label={t('aggregator.viewSellers')}
      className="w-[312px] p-3 text-body" onClose={close}>
      <div className="max-h-[40vh] overflow-y-auto">
        <SellerCodes id={String(item.id).replace(/^glenn-cat-/, '')} source={source} renderCode={renderCode} />
      </div>
    </AnchoredPopover>}
  </>;
}

export function GlennShop({ items, source, view, nameOf, actions, renderCode }: {
  items: AggregatorItem[];
  source: AggregatorSource;
  view: AggregatorViewMode;
  nameOf: (item: AggregatorItem) => string;
  actions: (item: AggregatorItem) => ReactNode;
  renderCode: CodeRenderer;
}) {
  const { t } = useTranslation();
  const card = view === 'card';
  // A text search returns seller records instead of catalog entries.
  const groups = new Map<string, AggregatorItem[]>();
  for (const item of items) {
    const id = String(item.id);
    const key = id.match(/^glenn-\d+-/)?.[0] ?? id;
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return <div className={card
    ? 'grid grid-cols-[repeat(auto-fill,minmax(min(266px,100%),1fr))] gap-3 content-start'
    : 'mp-card divide-y divide-border shrink-0 @container'}>
    {Array.from(groups, ([key, records]) => {
      const item = records[0];
      const catalog = Boolean(item.gameta_catalog_item);
      const price = getItemDisplayPrice(item);
      return <article key={key} data-aggregator-card={card ? 'shop' : undefined}
        data-aggregator-list-row={!card ? 'shop' : undefined}
        className={card
          ? 'mp-card p-3 flex flex-col gap-2' + (catalog ? '' : ' col-span-full')
          : 'flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-1.5'}>
        <div className="flex flex-1 items-center gap-3 min-w-0">
          <AggregatorItemVisual variant={card ? 'list' : 'compact'} icons={resolveAggregatorItemIcons('shop', item)} />
          <div className={card ? 'min-w-0 space-y-1' : 'flex-1 min-w-0 @[560px]:flex items-center gap-4'}>
            <h3 className="font-semibold flex-1 min-w-0 truncate" data-mp-tooltip={nameOf(item)}>{nameOf(item)}</h3>
            <div className="flex flex-wrap items-baseline gap-x-3 text-body text-text-secondary tabular-nums">
              {price !== null && <span><strong className="text-accent">{price}</strong> {t('aggregator.currency')}</span>}
              {catalog && <span>{t('aggregator.catalogPlanets')}: {item.item_count}</span>}
            </div>
          </div>
        </div>
        <div className={card ? 'flex items-center gap-1' : 'flex items-center gap-1 w-full @[560px]:w-auto'}>
          {catalog && <SellerButton item={item} source={source} renderCode={renderCode} />}
          {actions(item)}
        </div>
        {!catalog && <div className="w-full"><CodeRows items={records} renderCode={renderCode} /></div>}
      </article>;
    })}
  </div>;
}
