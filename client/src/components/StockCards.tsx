/** 库存页的卡片、排序和工具栏：料理「库存」和家具「材料库存」共用 */
import { Fragment, type ReactNode } from 'react';
import clsx from 'clsx';
import { useTranslation } from 'react-i18next';
import { Check, Pencil } from 'lucide-react';
import type { StockLevels } from '@/utils/cuisineInventory';
import type { MaterialQuality } from '@/utils/materialPrices';
import { StockItemEditor } from './CookingInventoryEdit';
import { HandbookItemIcon } from './handbook/HandbookItemIcon';
import { SearchInput } from './ui/SearchInput';
import { Segmented } from './ui/Segmented';

/** 库存里的一张卡片 */
export interface StockRow {
  id: string;
  /** 中文名，搜索时也按它的拼音和首字母匹配 */
  zhName: string;
  name: string;
  quality: MaterialQuality;
  levels: StockLevels;
  /** 这次读到的数量（各星级加起来） */
  total: number;
  /** counted：这次读到了；carried：只有不在这次覆盖范围内的旧数量；unknown：只有没读清数量的格子 */
  state: 'counted' | 'carried' | 'unknown';
  /** 沿用的旧数量是什么时候读到的 */
  carriedAt: string;
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

export function stockRow(item: Omit<StockRow, 'total' | 'state'>): StockRow {
  const total = sum(item.levels.counts);
  return { ...item, total, state: total > 0 ? 'counted' : sum(item.levels.carried) > 0 ? 'carried' : 'unknown' };
}

/** 有，或者可能有：读到了数量、沿用着旧数量，或者没读清 */
export function isStocked({ total, levels }: StockRow): boolean {
  return total > 0 || sum(levels.carried) > 0 || levels.unknown.some(Boolean) || levels.unknownStars;
}

/** 库存卡片排序：品质从金到白（默认），或数量从多到少（各星级加起来） */
export type StockSort = 'quality' | 'count';

/** 卡片底色和游戏里食材的品质底色一致：白、蓝、紫、金 */
export const QUALITY_CLASS: Record<MaterialQuality, string> = {
  0: 'border-border/70 bg-bg-elevated',
  1: 'mp-cook-thumb-normal',
  2: 'mp-cook-thumb-purple',
  3: 'mp-cook-thumb-gold',
};

/** 卡片的先后。修改时不按数量排，免得改完一格卡片跳走 */
export function compareStock(sort: StockSort, editing: boolean) {
  return (a: StockRow, b: StockRow) => {
    const byQuality = b.quality - a.quality;
    const byCount = editing ? 0 : b.total - a.total;
    return (sort === 'quality' || editing ? byQuality || byCount : byCount || byQuality) || a.name.localeCompare(b.name);
  };
}

/**
 * 一个星级的数量，三种状态：这次读到的数量；这次没读清（×?）；不在这次覆盖范围内，
 * 显示以前的数量（斜体变淡）。读到了数量、同一级还有没读清的格子时写成「×5+?」。
 */
function LevelCount({ count, carried, unknown, carriedAt }: { count: number; carried: number; unknown: boolean; carriedAt: string }) {
  const { t } = useTranslation();
  if (count > 0) {
    return (
      <span>
        ×{count}
        {unknown && <span className="text-warning" data-mp-tooltip={t('cookingWorkbench.inventoryUnknownCount')}>+?</span>}
      </span>
    );
  }
  if (unknown) {
    return <span className="text-warning" data-mp-tooltip={t('cookingWorkbench.inventoryUnknownCount')} data-stock-level="unknown">×?</span>;
  }
  if (carried > 0) {
    return (
      <span
        className="italic underline decoration-dotted underline-offset-2"
        data-mp-tooltip={t('cookingWorkbench.inventoryCarried', { time: carriedAt })}
        data-stock-level="carried"
      >
        ×{carried}
      </span>
    );
  }
  return <span className="opacity-45">×0</span>;
}

/** 一类材料：类名、种数和卡片。`onChange` 存改过的数量，不传时存进料理「库存」 */
export function StockGroup({ label, rows, editing, onChange }: {
  label: string;
  rows: readonly StockRow[];
  editing: boolean;
  onChange?: (id: string, counts: number[] | null) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="space-y-1.5">
      <div className="text-xs font-semibold text-text-secondary">
        {label}
        <span className="ml-1 tabular-nums opacity-75">{rows.length}</span>
      </div>
      <div
        className={clsx(
          'grid gap-1.5',
          editing ? 'grid-cols-[repeat(auto-fill,minmax(232px,1fr))]' : 'grid-cols-[repeat(auto-fill,minmax(188px,1fr))]',
        )}
      >
        {rows.map((row) => (
          <div
            key={row.id}
            className={clsx('flex items-center gap-2 rounded-md border px-2 py-1.5', QUALITY_CLASS[row.quality])}
            data-stock-item={row.id}
            data-quality={row.quality}
            data-stock-state={row.state}
          >
            <HandbookItemIcon name={row.zhName} size={28} />
            <div className={clsx('min-w-0 flex-1 truncate text-xs font-semibold text-text-primary', row.state === 'carried' && 'opacity-60')}>
              {row.name}
            </div>
            {editing ? (
              <StockItemEditor
                id={row.id}
                name={row.name}
                counts={row.levels.counts}
                carried={row.levels.carried}
                onChange={onChange}
                removable={!onChange || isStocked(row)}
              />
            ) : row.levels.counts.length > 1 ? (
              // 星级从上到下 3 星、2 星、1 星，竖着排不会撑出卡片
              <div className="grid shrink-0 grid-cols-[auto_auto] items-center gap-x-1 text-caption leading-[14px] text-text-secondary tabular-nums">
                {row.levels.counts
                  .map((count, index) => ({
                    count,
                    carried: row.levels.carried[index] ?? 0,
                    unknown: row.levels.unknown[index] ?? false,
                    stars: index + 1,
                  }))
                  .reverse()
                  .map(({ count, carried, unknown, stars }) => (
                    <Fragment key={stars}>
                      <span className={clsx('text-right tracking-[-1px]', count === 0 && !unknown && 'opacity-45')}>{'★'.repeat(stars)}</span>
                      <LevelCount count={count} carried={carried} unknown={unknown} carriedAt={row.carriedAt} />
                    </Fragment>
                  ))}
                {row.levels.unknownStars && (
                  <>
                    <span className="text-right text-warning" data-mp-tooltip={t('cookingWorkbench.inventoryUnknownStars')}>★?</span>
                    <span className="text-warning" data-mp-tooltip={t('cookingWorkbench.inventoryUnknownStars')}>×?</span>
                  </>
                )}
              </div>
            ) : (
              <span className="shrink-0 text-caption text-text-secondary tabular-nums">
                <LevelCount
                  count={row.total}
                  carried={row.levels.carried[0] ?? 0}
                  unknown={row.levels.unknown[0] ?? false}
                  carriedAt={row.carriedAt}
                />
              </span>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

/** 标题右边的按钮：扫描（各页自己的，作为 children）、修改、排序和搜索 */
export function StockToolbar({ editing, onEditing, sort, onSort, query, onQuery, children }: {
  editing: boolean;
  onEditing: (editing: boolean) => void;
  sort: StockSort;
  onSort: (sort: StockSort) => void;
  query: string;
  onQuery: (query: string) => void;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <>
      <div className="ml-auto flex flex-wrap items-center gap-2">
        {children}
        <button
          type="button"
          onClick={() => onEditing(!editing)}
          aria-pressed={editing}
          className={clsx('mp-btn mp-btn-sm shrink-0', editing && 'mp-btn-selected')}
          data-cooking-inventory-edit={editing ? 'on' : 'off'}
        >
          {editing ? <Check className="w-3.5 h-3.5 shrink-0 text-accent" /> : <Pencil className="w-3.5 h-3.5 shrink-0 text-accent" />}
          {editing ? t('common.done') : t('cookingWorkbench.inventoryEdit')}
        </button>
      </div>
      <div data-stock-sort={sort}>
        <Segmented
          semantic="toggle"
          size="sm"
          ariaLabel={t('cookingWorkbench.inventorySort')}
          value={sort}
          onChange={onSort}
          options={[
            { value: 'quality', label: t('cookingWorkbench.inventorySortQuality') },
            { value: 'count', label: t('cookingWorkbench.inventorySortCount') },
          ]}
        />
      </div>
      <SearchInput
        className="w-full sm:w-[220px]"
        type="text"
        value={query}
        onChange={onQuery}
        placeholder={t('cookingWorkbench.inventorySearch')}
        clear={{ label: t('cookingWorkbench.clearSearch'), onClick: () => onQuery('') }}
      />
    </>
  );
}
