import type { AggregatorItem } from '@/market/contract';
import type { AggregatorSource } from '@/types/config';
import { useTranslation } from 'react-i18next';
import { AggregatorItemVisual } from './AggregatorItemVisual';
import { resolveAggregatorItemIcons } from './aggregatorIcons';
import { shopCardGrid, getItemDisplayPrice, type AggregatorViewMode } from './aggregatorUtils';
import { SellerButton, type CodeRenderer, type SellerRenderer } from './SellerCodes';
import { useEffect, useRef, type ReactNode } from 'react';

// During continuous resizing, keep offscreen rows in the scroll range without
// rebuilding their paint records. Restore the whole document when sizing stops.
function useShopResize(items: AggregatorItem[], view: AggregatorViewMode) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const grid = ref.current;
    if (!grid || typeof ResizeObserver === 'undefined') return;
    let width: number | undefined;
    let timer: number | undefined;
    const rows = Array.from(grid.children) as HTMLElement[];
    const restore = (row: HTMLElement) => {
      row.style.height = '';
      row.style.contentVisibility = '';
    };
    const finish = () => {
      window.clearTimeout(timer);
      for (const row of rows) restore(row);
    };
    const resize = new ResizeObserver(([entry]) => {
      const previous = width;
      width = entry.contentRect.width;
      if (previous === undefined || previous === width) return;

      // Read the new grid positions before writing styles. A column change can
      // bring a previously hidden row onscreen in this very frame.
      const bottom = window.innerHeight;
      const bounds = rows.map(row => row.getBoundingClientRect());
      rows.forEach((row, i) => {
        const rect = bounds[i];
        if ((rect.bottom <= 0 || rect.top >= bottom) && !row.matches(':focus-within')) {
          row.style.height = rect.height + 'px';
          row.style.contentVisibility = 'hidden';
        } else {
          restore(row);
        }
      });
      window.clearTimeout(timer);
      timer = window.setTimeout(finish, 150);
    });
    resize.observe(grid);
    const pane = grid.closest('[data-floating]');
    pane?.addEventListener('scroll', finish);
    grid.addEventListener('keydown', finish);
    return () => {
      resize.disconnect();
      pane?.removeEventListener('scroll', finish);
      grid.removeEventListener('keydown', finish);
      finish();
    };
  }, [items, view]);
  return ref;
}

export function GlennShop({ items, source, view, nameOf, actions, renderCode, renderSeller }: {
  renderSeller: SellerRenderer;
  items: AggregatorItem[];
  source: AggregatorSource;
  view: AggregatorViewMode;
  nameOf: (item: AggregatorItem) => string;
  actions: (item: AggregatorItem) => ReactNode;
  renderCode: CodeRenderer;
}) {
  const { t, i18n } = useTranslation();
  const card = view === 'card';
  const grid = useShopResize(items, view);
  return <div ref={grid} className={card
    ? shopCardGrid
    : 'mp-card divide-y divide-border shrink-0'}>
    {items.map(item => {
      const price = getItemDisplayPrice(item);
      return <article key={item.id ?? item.item_name} data-aggregator-card={card ? 'shop' : undefined}
        data-aggregator-list-row={!card ? 'shop' : undefined}
        className={shopLayout(view)}>
        <div className={`flex items-center gap-2 min-w-0 ${card ? 'flex-1 min-h-[50px]' : 'flex-[1_1_220px] min-h-9'}`}>
          <AggregatorItemVisual language={i18n.language} variant={card ? 'list' : 'compact'} icons={resolveAggregatorItemIcons('shop', item)} />
          <div className={card ? 'flex-1 min-w-0 flex flex-col gap-1' : 'flex-1 min-w-0 flex items-center gap-3'}>
            <h3 className="font-semibold flex-1 min-w-0 truncate" data-mp-tooltip={nameOf(item)}>{nameOf(item)}</h3>
            {price !== null && <span className="shrink-0 whitespace-nowrap text-caption text-text-secondary tabular-nums">
              <strong className="text-accent">{price}</strong> {t('aggregator.currency')}
            </span>}
          </div>
          {card && actions(item)}
        </div>
        <div className={card ? 'min-w-0 -mx-1' : 'flex flex-wrap items-center gap-2 min-w-0 w-[458px] max-w-full ms-auto'}>
          <SellerButton key={source} item={item} itemName={nameOf(item)}
            source={source} renderSeller={renderSeller} renderCode={renderCode} />
          {!card && actions(item)}
        </div>
      </article>;
    })}
  </div>;
}

export function shopLayout(view: AggregatorViewMode) {
  return view === 'card'
    ? 'mp-card min-w-0 p-3 flex flex-col gap-3'
    : 'flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-1.5';
}
