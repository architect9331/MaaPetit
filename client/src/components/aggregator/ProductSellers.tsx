import { useCallback, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, Ellipsis } from 'lucide-react';
import type { AggregatorItem, ShopSellerPage } from '@/market/contract';
import { aggregatorFetch } from '@/services/aggregatorService';
import { AnchoredPopover } from '../ui/AnchoredPopover';
import { Button } from '../ui/Button';
import { getAggregatorErrorKey, getItemLikes, getItemStarCode } from './aggregatorUtils';
import { responseBelongsToWindow } from './useAggregatorFeed';
import type { CodeRenderer, RandomVisitRenderer } from './SellerCodes';

export type SellerRenderer = (seller: AggregatorItem, updateLikes: (delta: number) => void) => ReactNode;

export function appendSellers(previous: AggregatorItem[], rows: AggregatorItem[], name: string) {
  const seen = new Set(previous.map(getItemStarCode));
  const result = [...previous];
  for (const row of rows) {
    const code = getItemStarCode(row).toUpperCase();
    if (!code || seen.has(code)) continue;
    seen.add(code);
    result.push({ ...row, item_name: name, star_code: code });
  }
  return result;
}

export function ProductSellers({ item, capacity, card, renderSeller, renderPreview, renderCode, renderRandomVisit }: {
  item: AggregatorItem;
  capacity: number;
  card: boolean;
  renderSeller: SellerRenderer;
  renderRandomVisit: RandomVisitRenderer;
  renderPreview: CodeRenderer;
  renderCode: CodeRenderer;
}) {
  const { t } = useTranslation();
  const name = item.item_name ?? '';
  const preview = item.codes ?? [];
  const [sellers, setSellers] = useState(() => appendSellers([], preview, name));
  // Offsets count upstream rows, including duplicates. seller_count is only a summary.
  // Attribute filters supply an unordered sample of listings, not an API page.
  const [offset, setOffset] = useState(item.seller_count == null ? 0 : preview.length);
  const [more, setMore] = useState(item.seller_count == null || preview.length >= 12 || item.seller_count > preview.length);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  const label = t('aggregator.viewSellers');
  const inline = card ? 2 : capacity;

  async function loadMore() {
    if (loading || !more) return;
    setLoading(true);
    setError('');
    try {
      const response = await aggregatorFetch<ShopSellerPage>({
        endpoint: 'shop_items', shop: { kind: 'sellers', name, offset }, limit: 20,
      });
      const page = response.data;
      if (!responseBelongsToWindow(response, Date.now()) || page.item_name !== name
          || page.offset !== offset || !Array.isArray(page.codes)) throw new Error('Unexpected seller page');
      const next = offset + page.codes.length;
      setSellers(current => appendSellers(current, page.codes, name));
      setOffset(next);
      setMore(page.codes.length > 0 && next < page.total);
    } catch (cause) {
      setError(getAggregatorErrorKey(cause));
    } finally {
      setLoading(false);
    }
  }

  return <>
    <div className={card ? 'flex flex-col items-start gap-1 mr-auto' : 'flex flex-wrap items-center gap-1'}>
      {sellers.slice(0, inline).map(seller => {
        const code = getItemStarCode(seller);
        return <div className="flex flex-wrap items-center gap-1" key={code}>
          {card ? renderCode(code) : renderPreview(code)}
        </div>;
      })}
    </div>
    {renderRandomVisit(sellers, true)}
    <Button ref={anchor} variant="quiet" iconOnly={inline > 0} ariaLabel={label}
      icon={inline > 0 ? <Ellipsis size={16} /> : <ChevronDown size={14} />}
      tooltip={inline > 0 ? label : undefined} aria-haspopup="dialog" aria-expanded={open}
      onClick={() => setOpen(value => !value)}>{label}</Button>
    {open && <AnchoredPopover anchorRef={anchor} label={label} onClose={close}
      className="w-[480px] max-w-[calc(100vw-16px)] p-3 text-body flex flex-col gap-2">
      <div className="flex items-center gap-2 shrink-0">
        <h3 className="font-semibold truncate flex-1">{name}</h3>
        {renderRandomVisit(sellers, false)}
      </div>
      <div className="overflow-y-auto max-h-[48vh] divide-y divide-border">
        {sellers.map(seller => <div key={getItemStarCode(seller)} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 py-2">
          {renderSeller(seller, delta => setSellers(current => current.map(row =>
            row.id === seller.id ? { ...row, likes: Math.max(0, getItemLikes(row) + delta) } : row)))}
        </div>)}
        {!sellers.length && !more && <span>{t('aggregator.noCode')}</span>}
        {error && <div role="alert" className="py-2 text-error">{t(error)}</div>}
        {more && <Button className="w-full" variant="quiet" loading={loading} onClick={loadMore}>
          {t(error ? 'aggregator.retrySync' : 'aggregator.moreSellerCodes')}
        </Button>}
      </div>
    </AnchoredPopover>}
  </>;
}
