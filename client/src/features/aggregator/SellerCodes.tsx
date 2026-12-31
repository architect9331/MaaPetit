import { gameItemName } from '@/catalog/itemNames';
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronRight, Ellipsis } from 'lucide-react';
import { normalizeVisitStarCode } from '@/catalog/starCode';
import shopPlanet from '@/assets/shop-planet.svg';
import { getItemLikes, getItemStarCode, type AggregatorItem } from '@/catalog/listing';
import type { AggregatorSource } from '@/catalog/aggregatorSource';
import { Button } from '@/components/ui/Button';
import { AnchoredPopover } from '@/components/ui/AnchoredPopover';
import { getAggregatorErrorKey } from './errorText';
import { appendSellers, fetchSellers, previewSellers, type Sellers } from '@/services/shopSellersService';

export type CodeRenderer = (code: string) => ReactNode;

export function shuffleCodes(items: AggregatorItem[]) {
  const codes = [...new Set(items.map(row => getItemStarCode(row).toUpperCase()).filter(Boolean))];
  for (let i = codes.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [codes[i], codes[j]] = [codes[j], codes[i]];
  }
  return codes;
}

export type SellerRenderer = (seller: AggregatorItem, updateLikes: (delta: number) => void) => ReactNode;

function updateCodeFade(strip: HTMLDivElement) {
  const left = Math.min(28, Math.max(0, strip.scrollLeft));
  const right = Math.min(28, Math.max(0, strip.scrollWidth - strip.clientWidth - strip.scrollLeft));
  strip.style.maskImage = left || right
    ? `linear-gradient(to right, transparent, black ${left}px, black calc(100% - ${right}px), transparent)`
    : 'none';
}

// The countdown of the page ticks every second. Keep the loaded codes independent of that clock.
const SellerCodeStrip = memo(function SellerCodeStrip({ codes, renderCode }: {
  codes: string[];
  renderCode: CodeRenderer;
}) {
  // Equal-length, monospaced codes share one intrinsic grid track size. Empty
  // tracks reserve the full scroll range without mounting offscreen controls.
  const uniform = codes.every(code => code.length === codes[0].length && normalizeVisitStarCode(code));
  const [mounted, setMounted] = useState(1);
  const stripRef = useRef<HTMLDivElement>(null);
  const reveal = () => setMounted(codes.length);
  useLayoutEffect(() => {
    const strip = stripRef.current;
    if (!strip) return;
    const measure = () => {
      updateCodeFade(strip);
      if (!uniform || !strip.scrollWidth) return;
      const visible = Math.ceil(codes.length * strip.clientWidth / strip.scrollWidth);
      setMounted(previous => Math.max(previous, Math.min(codes.length, visible + 1)));
    };
    const resize = new ResizeObserver(measure);
    resize.observe(strip);
    return () => resize.disconnect();
  }, [codes, uniform]);

  return <div ref={stripRef} data-tab-wheel-scroll="true" onFocusCapture={reveal}
    onScroll={event => { reveal(); updateCodeFade(event.currentTarget); }}
    className="me-1 flex min-w-0 items-center overflow-x-auto overscroll-x-contain [scrollbar-width:none]">
    <div className="grid w-max shrink-0 grid-flow-col auto-cols-max gap-1.5"
      style={uniform ? { gridTemplateColumns: `repeat(${codes.length}, 1fr)` } : undefined}>
      {(uniform ? codes.slice(0, mounted) : codes).map(code => <span key={code} className="flex">{renderCode(code)}</span>)}
    </div>
  </div>;
});

export type SellerCache = Map<string, { sellers: Sellers; codes: string[]; visible: number }>;

export function SellerButton({ item, itemName, source, renderCode, renderSeller, cache }: {
  cache?: SellerCache;
  item?: AggregatorItem;
  itemName: string;
  source: AggregatorSource;
  renderCode: CodeRenderer;
  renderSeller?: SellerRenderer;
}) {
  const { t, i18n } = useTranslation();
  const name = item?.item_name ?? itemName;
  const anchor = useRef<HTMLButtonElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const activated = useRef(false);
  const pending = useRef<Promise<Sellers> | null>(null);
  const key = String(item?.id ?? name);
  const saved = cache?.get(key);
  const [sellers, setSellers] = useState(() => saved?.sellers ?? previewSellers(item));
  const [codes, setCodes] = useState(() => saved?.codes ?? shuffleCodes(sellers.rows));
  const [visible, setVisible] = useState(saved?.visible ?? 20);
  useEffect(() => {
    cache?.set(key, { sellers, codes, visible });
  }, [cache, key, sellers, codes, visible]);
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
      const incoming = shuffleCodes(page.rows);
      setCodes(current => [...new Set([...current, ...incoming])]);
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

  // Leave room for three domestic codes or two region-prefixed codes and the scrollbar.
  const popoverWidth = renderSeller ? 'w-[480px]' : source === 'cn' ? 'w-[412px]' : 'w-[352px]';
  const label = t('aggregator.moreStarCodes');
  const viewLabel = t(error ? 'aggregator.retrySync' : 'aggregator.viewSellers');
  const count = item?.seller_count ?? item?.item_count;
  const countLabel = count == null ? undefined : t('aggregator.planetCount', { count });
  const planets = count != null && <>
    <img src={shopPlanet} alt="" className="size-5 shrink-0" />
    <span className="tabular-nums">{count}</span>
  </>;
  return <>
    <div className={item ? 'flex-[1_1_300px] min-w-0' : 'w-[clamp(140px,32cqw,290px)] max-w-full'}>
      <div className="flex min-h-9 items-center">
        {codes.length ? <>
          <SellerCodeStrip codes={codes} renderCode={renderCode} />
          <button type="button" ref={anchor}
            className="ms-auto -me-1 h-8 inline-flex shrink-0 items-center gap-1 px-1.5 rounded-md text-caption text-text-secondary hover:text-text-primary hover:bg-bg-hover"
            aria-label={label} aria-description={countLabel} data-mp-tooltip={label} aria-haspopup="dialog" aria-expanded={open}
            onClick={() => setOpen(value => !value)}>
            {planets}<Ellipsis size={14} />
          </button>
        </> : <>
          {nextOffset === null ? (
            <span role="status" className="text-xs text-text-muted">{t('aggregator.noCode')}</span>
          ) : (
            <Button variant="quiet" size="sm" loading={loading} tooltip={error ? t(error) : undefined}
              trailing={!loading && <ChevronRight size={14} />}
              onMouseEnter={scheduleHover} onMouseLeave={cancelHover}
              onFocus={scheduleHover} onBlur={cancelHover}
              onClick={() => { cancelHover(); void loadMore(); }}>{viewLabel}</Button>
          )}
          {countLabel && <span className="ms-auto -me-1 inline-flex items-center gap-1 px-1.5 text-caption text-text-secondary" data-mp-tooltip={countLabel}>
            {planets}<Ellipsis size={14} className="invisible" aria-hidden="true" />
          </span>}
        </>}
      </div>
    </div>
    {open && <AnchoredPopover anchorRef={anchor} label={label} onClose={close}
      className={`${popoverWidth} max-w-[calc(100vw-16px)] p-3 text-body flex flex-col gap-2`}>
      <h3 className="font-semibold truncate shrink-0">{item ? itemName : gameItemName(name, i18n.language)}</h3>
      <div className="overflow-y-auto max-h-[48vh]">
        <div className={renderSeller ? undefined : 'flex flex-wrap gap-2 py-1'}>
          {rows.slice(0, visible).map(seller => <div key={getItemStarCode(seller)}
            className={renderSeller ? 'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 py-1 min-h-10' : 'flex max-w-full'}>
            {renderSeller ? renderSeller(seller, delta => setSellers(current => ({
              ...current, rows: current.rows.map(row => getItemStarCode(row) === getItemStarCode(seller)
                ? { ...row, likes: Math.max(0, getItemLikes(row) + delta) } : row),
            }))) : renderCode(getItemStarCode(seller))}
          </div>)}
        </div>
        {!rows.length && nextOffset === null && <span>{t('aggregator.noCode')}</span>}
        {error && <div role="alert" className="py-2 text-error">{t(error)}</div>}
        {(rows.length > visible || nextOffset !== null) && <Button className="w-full" variant="quiet" loading={loading} onClick={loadMore}>
          {t(error ? 'aggregator.retrySync' : 'aggregator.moreSellerCodes')}
        </Button>}
      </div>
    </AnchoredPopover>}
  </>;
}
