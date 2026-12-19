import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, Ellipsis } from 'lucide-react';
import type { AggregatorItem } from '@/market/contract';
import type { AggregatorSource } from '@/types/config';
import { AnchoredPopover } from '../ui/AnchoredPopover';
import { AggregatorItemVisual } from './AggregatorItemVisual';
import { resolveAggregatorItemIcons } from './aggregatorIcons';
import { getAggregatorErrorKey, getItemDisplayPrice, getItemStarCode, type AggregatorViewMode } from './aggregatorUtils';
import { useAggregatorFeed } from './useAggregatorFeed';

type CodeRenderer = (code: string) => ReactNode;

function sellerCodes(items: AggregatorItem[]) {
  return [...new Set(items.map(getItemStarCode).filter(Boolean))];
}

function sampleCodes(items: AggregatorItem[]) {
  const codes = sellerCodes(items);
  const sample: string[] = [];
  while (codes.length && sample.length < 3) {
    sample.push(...codes.splice(Math.floor(Math.random() * codes.length), 1));
  }
  return sample;
}

function CodeRows({ items, renderCode }: { items: AggregatorItem[]; renderCode: CodeRenderer }) {
  const { t } = useTranslation();
  const codes = sellerCodes(items);
  if (!codes.length) return <span className="text-text-muted">{t('aggregator.noCode')}</span>;
  return <div className="grid grid-cols-[repeat(auto-fit,minmax(min(132px,100%),1fr))] gap-2">
    {codes.map(code => <div key={code} className="flex flex-wrap items-center gap-1">{renderCode(code)}</div>)}
  </div>;
}

function SellerCodes({ id, source, renderCode, onLoaded }: {
  onLoaded: (items: AggregatorItem[]) => void;
  id: string;
  source: AggregatorSource;
  renderCode: CodeRenderer;
}) {
  const { t } = useTranslation();
  const request = useMemo(() => ({
    endpoint: 'shop_items' as const, source, search: '#' + id, page: 1, limit: 30,
  }), [id, source]);
  const feed = useAggregatorFeed(request, { aggregateAllPages: true, preserveSearch: true });
  const items = useMemo(() => feed.response?.data.items.filter(item =>
    String(item.id).startsWith('glenn-' + id + '-')) ?? [], [feed.response, id]);
  useEffect(() => {
    if (feed.responseMatchesRequest && items.length) onLoaded(items);
  }, [feed.responseMatchesRequest, items, onLoaded]);
  if (feed.error) return <div role="alert">
    {t(getAggregatorErrorKey(feed.error))}
    <button className="mp-btn mp-btn-sm" onClick={() => void feed.load(true)}>{t('aggregator.retrySync')}</button>
  </div>;
  if (feed.loading || feed.responseMatchesRequest === false) return <span role="status">{t('common.loading')}</span>;
  return <CodeRows items={items} renderCode={renderCode} />;
}

function SellerButton({ records, source, card, renderCode, renderPreview }: {
  records: AggregatorItem[];
  source: AggregatorSource;
  card: boolean;
  renderCode: CodeRenderer;
  renderPreview: CodeRenderer;
}) {
  const { t } = useTranslation();
  const anchorRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const item = records[0];
  const catalog = Boolean(item.gameta_catalog_item);
  const id = String(item.id).replace(/^glenn-(?:cat-)?/, '').split('-')[0];
  // Keep the anchor still while open. Only reuse a preview for this catalog snapshot.
  const loaded = useRef<AggregatorItem[]>([]);
  const onLoaded = useCallback((items: AggregatorItem[]) => { loaded.current = items; }, []);
  const [preview, setPreview] = useState<{ item: AggregatorItem; codes: string[] }>();
  const close = useCallback(() => {
    setOpen(false);
    if (catalog && loaded.current.length && preview?.item !== item) {
      setPreview({ item, codes: sampleCodes(loaded.current) });
    }
    loaded.current = [];
  }, [catalog, item, preview]);
  const codes = catalog ? (preview?.item === item ? preview.codes : []) : sellerCodes(records).slice(0, 3);
  const inline = !card && codes.length > 0;
  const label = t('aggregator.viewSellers');
  return <>
    <div className={card ? 'mr-auto' : 'flex items-center gap-1 mr-auto @[560px]:mr-0 @[560px]:justify-end @[680px]:w-[172px] @[830px]:w-[306px] @[980px]:w-[440px]'}>
      {inline && codes.map((code, index) => <span key={code} className={
        ['hidden @[680px]:flex', 'hidden @[830px]:flex', 'hidden @[980px]:flex'][index]
      }>{renderPreview(code)}</span>)}
      <button ref={anchorRef} type="button" aria-label={label} aria-haspopup="dialog"
        className={inline ? 'mp-btn mp-btn-sm @[680px]:px-2' : 'mp-btn mp-btn-sm'}
        data-mp-tooltip={inline ? label : undefined}
        aria-expanded={open} onClick={() => open ? close() : setOpen(true)}>
        <span className={inline ? 'inline-flex items-center gap-1 @[680px]:hidden' : 'inline-flex items-center gap-1'}>
          {label}<ChevronDown size={14} className={open ? 'rotate-180' : undefined} />
        </span>
        {inline && <Ellipsis size={16} className="hidden @[680px]:block" />}
      </button>
    </div>
    {open && <AnchoredPopover anchorRef={anchorRef} label={label}
      className="w-[312px] p-3 text-body" onClose={close}>
      <div className="max-h-[40vh] overflow-y-auto">
        <SellerCodes id={id} source={source} renderCode={renderCode} onLoaded={onLoaded} />
      </div>
    </AnchoredPopover>}
  </>;
}

export function GlennShop({ items, source, view, nameOf, actions, renderCode, renderPreview }: {
  renderPreview: CodeRenderer;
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
              {catalog && <span>{t('aggregator.planetCount', { count: item.item_count ?? 0 })}</span>}
            </div>
          </div>
        </div>
        <div className={card ? 'flex items-center gap-1' : 'flex items-center gap-1 w-full @[560px]:w-auto'}>
          {(catalog || !card) && <SellerButton key={source} records={records} card={card} source={source}
            renderCode={renderCode} renderPreview={renderPreview} />}
          {actions(item)}
        </div>
        {card && !catalog && <div className="w-full"><CodeRows items={records} renderCode={renderCode} /></div>}
      </article>;
    })}
  </div>;
}
