import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, Ellipsis } from 'lucide-react';
import type { AggregatorItem } from '@/market/contract';
import type { AggregatorSource } from '@/types/config';
import { Button } from '../ui/Button';
import { AnchoredPopover } from '../ui/AnchoredPopover';
import { getAggregatorErrorKey, getItemStarCode, getItemLikes } from './aggregatorUtils';
import { appendSellers, fetchSellers, previewSellers, type Sellers } from './shopSellers';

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

export type SellerRenderer = (seller: AggregatorItem, updateLikes: (delta: number) => void) => ReactNode;

export function SellerButton({ item, itemName, source, capacity, card = false, renderCode, renderSeller }: {
  item?: AggregatorItem;
  itemName: string;
  source: AggregatorSource;
  capacity: number;
  card?: boolean;
  renderCode: CodeRenderer;
  renderSeller?: SellerRenderer;
}) {
  const { t, i18n } = useTranslation();
  const name = item?.item_name ?? itemName;
  const anchor = useRef<HTMLButtonElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const activated = useRef(false);
  const pending = useRef<Promise<Sellers> | null>(null);
  const [sellers, setSellers] = useState(() => previewSellers(item));
  const [sample, setSample] = useState(() => sampleCodes(sellers.rows));
  const [visible, setVisible] = useState(20);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const cancelHover = () => window.clearTimeout(timer.current);
  useEffect(() => () => {
    window.clearTimeout(timer.current);
    pending.current = null;
  }, []);

  function requestPage(offset: number) {
    if (pending.current) return pending.current;
    const request: Promise<Sellers> = fetchSellers(item, name, source, i18n.language, offset,
      () => pending.current !== request);
    pending.current = request;
    return request;
  }

  const { rows, nextOffset } = sellers;
  function scheduleHover() {
    if (pending.current || rows.length || open || nextOffset === null) return;
    cancelHover();
    timer.current = window.setTimeout(() => {
      const request = requestPage(nextOffset);
      void request.catch(() => {
        if (pending.current === request && !activated.current) pending.current = null;
      });
    }, 120);
  }

  async function loadMore() {
    if (rows.length > visible) return setVisible(count => count + 20);
    if (loading || nextOffset === null) return;
    activated.current = true;
    setLoading(true);
    setError('');
    const request = requestPage(nextOffset);
    try {
      const page = await request;
      if (pending.current !== request) return;
      setSellers(current => ({ rows: appendSellers(current.rows, page.rows, name), nextOffset: page.nextOffset }));
      if (!sample.length) setSample(sampleCodes(page.rows));
      if (rows.length) setVisible(count => count + 20);
    } catch (cause) {
      if (pending.current === request) setError(getAggregatorErrorKey(cause));
    } finally {
      if (pending.current === request) {
        pending.current = null;
        activated.current = false;
        setLoading(false);
      }
    }
  }

  function activate() {
    cancelHover();
    if (open) return close();
    setOpen(true);
    if (!rows.length) void loadMore();
  }

  const preview = sample.slice(0, card ? 2 : capacity);
  const inline = preview.length > 0;
  const label = t('aggregator.viewSellers');
  return <>
    <div className={card ? 'w-full flex items-center justify-between gap-1' : 'flex items-center gap-1 mr-auto @[560px]:mr-0 @[560px]:justify-end'}>
      {inline && <div className="flex flex-wrap items-center gap-1.5 min-w-0">
        {preview.map(code => <span key={code} className="flex">{renderCode(code)}</span>)}
      </div>}
      <Button ref={anchor} variant="quiet" iconOnly={inline} ariaLabel={label}
        icon={inline ? <Ellipsis size={16} /> : undefined}
        trailing={!inline && <ChevronDown size={14} className={open ? 'rotate-180' : undefined} />}
        tooltip={inline ? label : undefined} aria-haspopup="dialog" aria-expanded={open}
        onMouseEnter={scheduleHover} onMouseLeave={cancelHover}
        onFocus={scheduleHover} onBlur={cancelHover} onClick={activate}>{label}</Button>
    </div>
    {open && <AnchoredPopover anchorRef={anchor} label={label} onClose={close}
      className="w-[480px] max-w-[calc(100vw-16px)] p-3 text-body flex flex-col gap-2">
      <h3 className="font-semibold truncate shrink-0">{itemName}</h3>
      <div className="overflow-y-auto max-h-[48vh]">
        {rows.slice(0, visible).map(seller => <div key={getItemStarCode(seller)}
          className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 py-1 min-h-10">
          {renderSeller ? renderSeller(seller, delta => setSellers(current => ({
            ...current, rows: current.rows.map(row => getItemStarCode(row) === getItemStarCode(seller)
              ? { ...row, likes: Math.max(0, getItemLikes(row) + delta) } : row),
          }))) : renderCode(getItemStarCode(seller))}
        </div>)}
        {!rows.length && nextOffset === null && <span>{t('aggregator.noCode')}</span>}
        {error && <div role="alert" className="py-2 text-error">{t(error)}</div>}
        {(rows.length > visible || nextOffset !== null) && <Button className="w-full" variant="quiet" loading={loading} onClick={loadMore}>
          {t(error ? 'aggregator.retrySync' : 'aggregator.moreSellerCodes')}
        </Button>}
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
      setCapacity(width >= 910 ? 2 : width >= 710 ? 1 : 0);
    });
    observer.observe(listRef.current);
    return () => observer.disconnect();
  }, [card]);
  return { listRef, capacity: card ? 0 : capacity };
}
