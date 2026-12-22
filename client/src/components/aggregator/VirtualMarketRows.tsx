import { memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';

interface MarketCellsProps<T> {
  items: T[];
  render: (item: T) => ReactNode;
}

function Cells<T>({ items, render, first, columns }: MarketCellsProps<T> & {
  first: number;
  columns: number;
}): ReactNode {
  return items.slice(first, first + columns).map(render);
}

const MarketCells = memo(Cells) as typeof Cells;

export function VirtualMarketRows<T>({ items, card, render, loadMore, gridClass, cardHeight }: MarketCellsProps<T> & {
  card: boolean;
  gridClass: string;
  cardHeight: number;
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
    estimateSize: () => card ? cardHeight : 49,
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
  const last = virtual.range?.endIndex ?? -1;
  const nearEnd = last >= count - 1 || ((virtual.scrollOffset ?? 0) > 0 && last >= count - 2);
  useEffect(() => {
    if (nearEnd) loadMore?.();
  }, [nearEnd, count, loadMore]);
  return <div ref={root} className={`relative shrink-0 [overflow-anchor:none] ${card ? '' : 'mp-card'}`}
    style={{ height: virtual.getTotalSize() }}>
    {rows.map(row => {
      const first = row.index * columns;
      return <div key={row.key} data-index={row.index} ref={virtual.measureElement}
        className={`absolute inset-x-0 ${card ? gridClass : 'border-b border-border @container'}`}
        style={{ top: row.start - margin }}>
        <MarketCells items={items} render={render} first={first} columns={columns} />
      </div>;
    })}
  </div>;
}
