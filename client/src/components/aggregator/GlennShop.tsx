import type { AggregatorItem } from '@/market/contract';
import type { AggregatorSource } from '@/types/config';
import { useTranslation } from 'react-i18next';
import { AggregatorItemVisual } from './AggregatorItemVisual';
import { resolveAggregatorItemIcons } from './aggregatorIcons';
import { shopCardGrid, getItemDisplayPrice, type AggregatorViewMode } from './aggregatorUtils';
import { SellerButton, type CodeRenderer, type SellerRenderer, type SellerCache } from './SellerCodes';
import { memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';

interface ProductCellsProps {
  items: AggregatorItem[];
  render: (item: AggregatorItem) => ReactNode;
}

const ProductCells = memo(function ProductCells({ items, render, first, columns }: ProductCellsProps & {
  first: number;
  columns: number;
}) {
  return items.slice(first, first + columns).map(render);
});

function ProductRows({ items, card, render, loadMore }: ProductCellsProps & {
  card: boolean;
  loadMore?: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [geometry, setGeometry] = useState({ columns: 1, margin: 0, gap: 0 });
  const { columns, margin, gap } = geometry;
  const count = Math.ceil(items.length / columns);
  const virtual = useVirtualizer<HTMLElement, HTMLDivElement>({
    count, overscan: 2, gap, scrollMargin: margin, useFlushSync: false,
    initialRect: { width: 1024, height: 720 },
    getScrollElement: () => root.current?.closest<HTMLElement>('.mp-scroll-pane') ?? null,
    estimateSize: () => card ? 124 : 49,
  });
  const anchor = useRef<number | null>(null);
  useLayoutEffect(() => {
    const grid = root.current;
    const pane = virtual.scrollElement;
    if (!grid || !pane) return;
    const measure = () => {
      const row = grid.firstElementChild;
      if (!row) return;
      const style = getComputedStyle(row);
      const next = card ? style.gridTemplateColumns.split(' ').length : 1;
      const offset = Math.round(grid.getBoundingClientRect().top - pane.getBoundingClientRect().top + pane.scrollTop);
      const spacing = card ? parseFloat(style.rowGap) || 0 : 0;
      if (next === columns && margin === offset && gap === spacing) return;
      if (next !== columns && pane.scrollTop > offset) {
        anchor.current = (virtual.range?.startIndex ?? 0) * columns;
      }
      setGeometry({ columns: next, margin: offset, gap: spacing });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(grid);
    if (grid.parentElement) observer.observe(grid.parentElement);
    return () => observer.disconnect();
  }, [card, columns, margin, gap, virtual]);
  useLayoutEffect(() => {
    virtual.measure();
    if (anchor.current !== null) {
      virtual.scrollToIndex(Math.floor(anchor.current / columns), { align: 'start' });
      anchor.current = null;
    }
  }, [card, columns, virtual]);
  const rows = virtual.getVirtualItems();
  const last = rows[rows.length - 1]?.index ?? -1;
  useEffect(() => {
    if (last >= count - 4) loadMore?.();
  }, [last, count, loadMore]);
  return <div ref={root} className={`relative shrink-0 [overflow-anchor:none] ${card ? '' : 'mp-card'}`}
    style={{ height: virtual.getTotalSize() }}>
    {rows.map(row => {
      const first = row.index * columns;
      return <div key={row.key} data-index={row.index} ref={virtual.measureElement}
        className={`absolute inset-x-0 ${card ? shopCardGrid : 'border-b border-border'}`}
        style={{ top: row.start - margin }}>
        <ProductCells items={items} render={render} first={first} columns={columns} />
      </div>;
    })}
  </div>;
}

export function GlennShop({ items, source, view, nameOf, actions, renderCode, renderSeller, loadMore }: {
  loadMore?: () => void;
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
  const [cache] = useState<SellerCache>(() => new Map());
  return <ProductRows items={items} card={card} loadMore={loadMore} render={item => {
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
        <SellerButton cache={cache} key={source} item={item} itemName={nameOf(item)}
          source={source} renderSeller={renderSeller} renderCode={renderCode} />
        {!card && actions(item)}
      </div>
    </article>;
  }} />;
}

export function shopLayout(view: AggregatorViewMode) {
  return view === 'card'
    ? 'mp-card min-w-0 p-3 flex flex-col gap-3'
    : 'flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-1.5';
}
