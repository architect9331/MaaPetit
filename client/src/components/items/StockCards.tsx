/** 库存页的卡片、排序和工具栏：料理「库存」和家具「材料库存」共用 */
import { Fragment, type ReactNode } from 'react';
import clsx from 'clsx';
import { useTranslation } from 'react-i18next';
import { Check, Pencil } from 'lucide-react';
import { isStocked, shownItem, type EnteredCounts, type Inventory, type ShownItem, type ShownLevel } from '@/records/inventory';
import type { MaterialQuality } from '@/catalog/materialPrices';
import { StockItemEditor } from './StockEdit';
import { HandbookItemIcon } from './HandbookItemIcon';
import { qualityClass } from './qualityClass';
import { SearchInput } from '@/components/ui/SearchInput';
import { Segmented } from '@/components/ui/Segmented';
import { timeText } from '@/utils/uiText';

interface StockThing {
  id: string;
  /** 中文名，搜索时也按它的拼音和首字母匹配 */
  zhName: string;
  name: string;
  quality: MaterialQuality;
}

/** 库存里的一张卡片 */
export interface StockRow extends StockThing, ShownItem {
  /** counted：有读到或填的数量；carried：只有上次查看以前的旧数量；unknown：只有没读清数量的格子 */
  state: 'counted' | 'carried' | 'unknown';
}

export function stockRow(inventory: Inventory | null, thing: StockThing): StockRow {
  const shown = shownItem(inventory, thing.id);
  return { ...thing, ...shown, state: shown.total > 0 ? 'counted' : shown.hints.some(Boolean) ? 'carried' : 'unknown' };
}

/** 库存卡片排序：品质从金到白（默认），或数量从多到少（各星级加起来） */
export type StockSort = 'quality' | 'count';

/** 食材资料里的品质从 0 数起 */
export const stockQualityClass = (quality: MaterialQuality) => qualityClass(quality + 1);

/** 卡片的先后。修改时不按数量排，免得改完一格卡片跳走 */
export function compareStock(sort: StockSort, editing: boolean) {
  return (a: StockRow, b: StockRow) => {
    const byQuality = b.quality - a.quality;
    const byCount = editing ? 0 : b.total - a.total;
    return (sort === 'quality' || editing ? byQuality || byCount : byCount || byQuality) || a.name.localeCompare(b.name);
  };
}

/**
 * 一个星级的数量，四种状态：读到或填的数量；没读清（×?）；最后一次查看没看到、又说不准用完没有的，
 * 显示以前的数量（斜体变淡）；没人看过（变淡的 ×?）。读到了数量、同一级还有没读清的格子时写成「×5+?」。
 */
function LevelCount({ level }: { level: ShownLevel }) {
  const { t } = useTranslation();
  if (level.is === 'counted') {
    return (
      <span>
        ×{level.count}
        {level.more && <span className="text-warning" data-mp-tooltip={t('cookingWorkbench.inventoryUnknownCount')}>+?</span>}
      </span>
    );
  }
  if (level.is === 'unread' || (level.is === 'old' && level.count === null)) {
    return <span className="text-warning" data-mp-tooltip={t('cookingWorkbench.inventoryUnknownCount')} data-stock-level="unknown">×?</span>;
  }
  if (level.is === 'old') {
    return (
      <span
        className="italic underline decoration-dotted underline-offset-2"
        data-mp-tooltip={t('cookingWorkbench.inventoryCarried', { time: timeText(level.at) })}
        data-stock-level="carried"
      >
        ×{level.count}
      </span>
    );
  }
  if (level.is === 'open') return <span className="opacity-45" data-stock-level="unread">×?</span>;
  return <span className="opacity-45">×0</span>;
}

/**
 * 一类材料：类名、种数和卡片。`onChange` 存改过的数量，不传时照填的存。
 * `account` 是数量记在哪个账号下的：换了账号，填了一半的不留到另一个账号，两边数量一样时也不留
 */
export function StockGroup({ account, label, rows, editing, onChange }: {
  account: string | null;
  label: string;
  rows: readonly StockRow[];
  editing: boolean;
  onChange?: (id: string, counts: EnteredCounts) => void;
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
            className={clsx('flex items-center gap-2 rounded-md border px-2 py-1.5', stockQualityClass(row.quality))}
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
                key={account}
                id={row.id}
                name={row.name}
                counts={row.counts}
                old={row.hints}
                onChange={onChange}
                removable={!onChange || isStocked(row)}
              />
            ) : row.levels.length > 1 ? (
              // 星级从上到下 3 星、2 星、1 星，竖着排不会撑出卡片
              <div className="grid shrink-0 grid-cols-[auto_auto] items-center gap-x-1 text-caption leading-[14px] text-text-secondary tabular-nums">
                {row.levels
                  .map((level, index) => ({ level, stars: index + 1 }))
                  .reverse()
                  .map(({ level, stars }) => (
                    <Fragment key={stars}>
                      <span className={clsx('text-right tracking-[-1px]', level.is !== 'counted' && level.is !== 'unread' && 'opacity-45')}>{'★'.repeat(stars)}</span>
                      <LevelCount level={level} />
                    </Fragment>
                  ))}
                {row.starless && (
                  <>
                    <span className="text-right text-warning" data-mp-tooltip={t('cookingWorkbench.inventoryUnknownStars')}>★?</span>
                    <span className="text-warning" data-mp-tooltip={t('cookingWorkbench.inventoryUnknownStars')}>×?</span>
                  </>
                )}
              </div>
            ) : (
              <span className="shrink-0 text-caption text-text-secondary tabular-nums">
                <LevelCount level={row.levels[0]} />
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
