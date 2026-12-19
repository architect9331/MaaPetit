import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, Ellipsis, Hash } from 'lucide-react';
import type { AggregatorItem } from '@/market/contract';
import type { AggregatorSource } from '@/types/config';
import { Button } from '../ui/Button';
import { AnchoredPopover } from '../ui/AnchoredPopover';
import { AggregatorItemVisual } from './AggregatorItemVisual';
import { resolveAggregatorItemIcons } from './aggregatorIcons';
import { getAggregatorErrorKey, getItemDisplayPrice, getItemStarCode, type AggregatorViewMode } from './aggregatorUtils';
import { fetchAggregatedPages, LOCAL_SEARCH_MAX_PAGES } from './useAggregatorFeed';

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

function SellerButton({ records, source, capacity, card, renderCode, renderPreview }: {
  records: AggregatorItem[];
  source: AggregatorSource;
  renderPreview: CodeRenderer;
  capacity: number;
  card: boolean;
  renderCode: CodeRenderer;
}) {
  const { t } = useTranslation();
  const item = records[0];
  const catalog = Boolean(item.gameta_catalog_item);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const activated = useRef(false);
  const pending = useRef<Promise<AggregatorItem[]> | null>(null);
  const [result, setResult] = useState<{ items: AggregatorItem[]; sample: string[]; count: number }>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const cancelHover = () => window.clearTimeout(timer.current);

  useEffect(() => {
    setResult(undefined);
    setLoading(false);
    setOpen(false);
    setError('');
    return () => {
      window.clearTimeout(timer.current);
      pending.current = null;
      activated.current = false;
    };
  }, [item]);

  // Warm only the targeted product. A click joins the same request, even mid-flight.
  function load() {
    if (pending.current) return pending.current;
    const id = String(item.id).replace(/^glenn-(?:cat-)?/, '').split('-')[0];
    const request: Promise<AggregatorItem[]> = fetchAggregatedPages(
      { endpoint: 'shop_items', source, search: '#' + id },
      false, () => pending.current !== request, LOCAL_SEARCH_MAX_PAGES, true,
    ).then(response => response?.data.items.filter(row => String(row.id).startsWith('glenn-' + id + '-')) ?? []);
    pending.current = request;
    return request;
  }

  function scheduleHover() {
    if (pending.current || result || open) return;
    cancelHover();
    timer.current = window.setTimeout(() => {
      const request = load();
      void request.catch(() => {
        if (pending.current === request && !activated.current) pending.current = null;
      });
    }, 120);
  }

  const preview = result?.sample ?? (catalog ? [] : sellerCodes(records).slice(0, 3));
  const inline = capacity > 0 && preview.length > 0;
  const showDialog = !capacity || inline;
  const label = t('aggregator.viewSellers');
  async function activate() {
    cancelHover();
    if (open && !error) return close();
    if (showDialog) setOpen(true);
    if (result) return;
    activated.current = true;
    setLoading(true);
    setError('');
    const request = load();
    try {
      const items = await request;
      if (pending.current !== request) return;
      const sample = catalog ? sampleCodes(items) : preview;
      setResult({ items, sample, count: sellerCodes(items).length });
      if (!sample.length) setOpen(true);
    } catch (cause) {
      if (pending.current !== request) return;
      setError(getAggregatorErrorKey(cause));
      setOpen(true);
    } finally {
      if (pending.current === request) {
        pending.current = null;
        activated.current = false;
        setLoading(false);
      }
    }
  }

  return <>
    <div className={card ? 'mr-auto' : 'flex items-center gap-1 mr-auto @[560px]:mr-0 @[560px]:justify-end @[680px]:w-[172px] @[830px]:w-[306px] @[980px]:w-[440px]'}>
      {preview.slice(0, capacity).map(code => <span key={code} className="flex">{renderPreview(code)}</span>)}
      {(!inline || !result || result.count > capacity || open) && (
        <Button ref={anchorRef} variant="quiet" iconOnly={inline} ariaLabel={label}
          icon={inline ? <Ellipsis size={16} /> : capacity ? <Hash size={15} /> : undefined}
          trailing={!capacity && !loading && <ChevronDown size={14} className={open ? 'rotate-180' : undefined} />}
          tooltip={inline ? label : undefined} loading={loading && !open}
          aria-haspopup={showDialog ? 'dialog' : undefined} aria-expanded={showDialog ? open : undefined}
          onMouseEnter={scheduleHover} onMouseLeave={cancelHover}
          onFocus={scheduleHover} onBlur={cancelHover} onClick={activate}>{label}</Button>
      )}
    </div>
    {open && <AnchoredPopover anchorRef={anchorRef} label={label}
      className="w-[312px] p-3 text-body" onClose={close}>
      <div className="max-h-[40vh] overflow-y-auto">
        {error ? <div role="alert">
          {t(error)}
          <Button onClick={activate}>{t('aggregator.retrySync')}</Button>
        </div> : result ? <CodeRows items={result.items} renderCode={renderCode} />
          : <span role="status">{t('common.loading')}</span>}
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
  const listRef = useRef<HTMLDivElement>(null);
  const [capacity, setCapacity] = useState(0);
  useEffect(() => {
    if (card || !listRef.current) return;
    const observer = new ResizeObserver(([entry]) => {
      const width = entry.contentRect.width;
      setCapacity(width >= 980 ? 3 : width >= 830 ? 2 : width >= 680 ? 1 : 0);
    });
    observer.observe(listRef.current);
    return () => observer.disconnect();
  }, [card]);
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
        <div className={card ? 'flex flex-wrap items-center gap-1' : 'flex flex-wrap items-center gap-1 w-full @[560px]:w-auto'}>
          {(catalog || !card) && <SellerButton key={source} capacity={card ? 0 : capacity} records={records} card={card} source={source}
            renderCode={renderCode} renderPreview={renderPreview} />}
          {actions(item)}
        </div>
        {card && !catalog && <div className="w-full"><CodeRows items={records} renderCode={renderCode} /></div>}
      </article>;
    })}
  </div>;
}
