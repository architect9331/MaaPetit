import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, ChevronLeft, Ellipsis } from 'lucide-react';
import type { AggregatorItem } from '@/market/contract';
import type { AggregatorSource } from '@/types/config';
import { Button } from '../ui/Button';
import { AnchoredPopover } from '../ui/AnchoredPopover';
import { getAggregatorErrorKey, getItemStarCode, isGametaSource } from './aggregatorUtils';
import { fetchAggregatedPages, LOCAL_SEARCH_MAX_PAGES } from './useAggregatorFeed';
import { isActiveShoppingListing } from '@/aggregator/aggregatorItemSubscriptions';
import { expandLocalizedMarketSearch } from './aggregatorLocale';

export type CodeRenderer = (code: string) => ReactNode;

function sellerCodes(items: AggregatorItem[]) {
  return [...new Set(items.map(row => getItemStarCode(row).toUpperCase()).filter(Boolean))];
}

export function sampleCodes(items: AggregatorItem[]) {
  const codes = sellerCodes(items);
  const sample: string[] = [];
  while (codes.length && sample.length < 2) {
    sample.push(...codes.splice(Math.floor(Math.random() * codes.length), 1));
  }
  return sample;
}

export function CodeRows({ items, renderCode }: { items: AggregatorItem[]; renderCode: CodeRenderer }) {
  const { t } = useTranslation();
  const [visible, setVisible] = useState(20);
  const codes = sellerCodes(items);
  if (!codes.length) return <span className="text-text-muted">{t('aggregator.noCode')}</span>;
  return <div className="grid grid-cols-[repeat(auto-fit,minmax(min(132px,100%),1fr))] gap-2">
    {codes.slice(0, visible).map(code => <div key={code} className="flex flex-wrap items-center gap-1">{renderCode(code)}</div>)}
    {visible < codes.length && <Button className="col-span-full" variant="quiet"
      onClick={() => setVisible(count => count + 20)}>{t('aggregator.moreSellerCodes')}</Button>}
  </div>;
}

export function SellerButton({ records, itemName, source, capacity, card = false, renderCode, renderPreview }: (
  { records: AggregatorItem[]; itemName?: never } | { itemName: string; records?: never }
) & {
  source: AggregatorSource;
  renderPreview: CodeRenderer;
  capacity: number;
  card?: boolean;
  renderCode: CodeRenderer;
}) {
  const { t, i18n } = useTranslation();
  const item = records?.[0];
  const catalog = !item || Boolean(item.gameta_catalog_item);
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
  }, [item?.id, itemName, source]);

  // Warm only the targeted product. A click joins the same request, even mid-flight.
  function load() {
    if (pending.current) return pending.current;
    const query = async (search: string) => {
      const response = await fetchAggregatedPages(
        { endpoint: 'shop_items', source, search },
        false, () => pending.current !== request, LOCAL_SEARCH_MAX_PAGES, true,
      );
      return response?.data.items ?? [];
    };
    const byId = async (id: string) => (await query('#' + id))
      .filter(row => String(row.id).startsWith('glenn-' + id + '-'));
    const byName = async (name: string) => {
      const external = isGametaSource(source);
      const rows = await query(external ? expandLocalizedMarketSearch(name, i18n.language) : name);
      const matches = rows.filter(row => isActiveShoppingListing(name, row));
      // Gameta text search caps each product at 30 sellers. Exact IDs return all pages.
      const id = external && matches.length >= 30 && String(matches[0].id).match(/^glenn-(\d+)-/)?.[1];
      return id ? byId(id) : matches;
    };
    const request: Promise<AggregatorItem[]> = records
      ? byId(String(records[0].id).replace(/^glenn-(?:cat-)?/, '').split('-')[0])
      : byName(itemName);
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

  const preview = result?.sample ?? (catalog ? [] : sellerCodes(records ?? []).slice(0, 2));
  const inline = (card || capacity > 0) && preview.length > 0;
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
    <div className={card ? 'w-full flex items-center justify-between gap-1' : 'flex items-center gap-1 mr-auto @[560px]:mr-0 @[560px]:justify-end @[680px]:w-[172px] @[830px]:w-[306px]'}>
      {card && inline ? <div className="flex flex-col items-start gap-1">
        {preview.map(code => <div key={code} className="flex flex-wrap items-center gap-1">{renderCode(code)}</div>)}
      </div> : preview.slice(0, capacity).map(code => <span key={code} className="flex">{renderPreview(code)}</span>)}
      {(card || !inline || !result || result.count > Math.min(capacity, 2) || open) && (
        <Button ref={anchorRef} variant="quiet" iconOnly={inline} ariaLabel={label}
          icon={inline ? <Ellipsis size={16} /> : capacity ? <ChevronLeft size={16} /> : undefined}
          trailing={!inline && !capacity && !loading && <ChevronDown size={14} className={open ? 'rotate-180' : undefined} />}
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

export function useSellerCapacity(card = false) {
  const listRef = useRef<HTMLDivElement>(null);
  const [capacity, setCapacity] = useState(0);
  useEffect(() => {
    if (card || !listRef.current) return;
    const observer = new ResizeObserver(([entry]) => {
      const width = entry.contentRect.width;
      setCapacity(width >= 830 ? 2 : width >= 680 ? 1 : 0);
    });
    observer.observe(listRef.current);
    return () => observer.disconnect();
  }, [card]);
  return { listRef, capacity: card ? 0 : capacity };
}
