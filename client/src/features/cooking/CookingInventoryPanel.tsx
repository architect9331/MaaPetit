import { Fragment, useMemo, useState } from 'react';
import clsx from 'clsx';
import { useTranslation } from 'react-i18next';
import { Check, Loader2, PackageOpen, Pencil, ScanLine, Square } from 'lucide-react';
import { HandbookItemIcon } from '@/components/items/HandbookItemIcon';
import { SearchInput } from '@/components/ui/SearchInput';
import { Segmented } from '@/components/ui/Segmented';
import { AddStockItem, StockItemEditor } from '@/components/items/CookingInventoryEdit';
import type { CuisineInventory, UnresolvedStack } from '@/records/cuisineRecordService';
import { cuisineScanAvailable, startInventoryScan, stopCuisineScan, useCuisineScan } from '@/services/cuisineScanService';
import { isPartial, stockLevels, unresolvedStacks, type StockLevels } from '@/records/cuisineInventory';
import { getMaterialById, type MaterialCategory, type MaterialQuality } from '@/catalog/materialPrices';
import { cookingItems } from '@/catalog/handbookCooking';
import { cookingMaterialName } from '@/catalog/cookingMaterialName';
import { matchesPinyinQuery } from '@/utils/pinyinSearch';

const CATEGORY_ORDER: (MaterialCategory | 'other')[] = [
  'aquatic', 'coastal', 'terrestrial', 'crop', 'flower', 'forage', 'env_plant', 'material', 'other',
];

interface StockRow {
  id: string;
  /** 中文名，搜索时也按它的拼音和首字母匹配 */
  zhName: string;
  name: string;
  category: MaterialCategory | 'other';
  quality: MaterialQuality;
  levels: StockLevels;
  /** 这次读到的数量（各星级加起来） */
  total: number;
  /** counted：这次读到了；carried：只有不在这次覆盖范围内的旧数量；unknown：只有没读清数量的格子 */
  state: 'counted' | 'carried' | 'unknown';
}

/** 没认出是哪种食材的格子，相同的合在一起 */
interface UnresolvedGroup {
  key: string;
  stack: UnresolvedStack;
  cells: number;
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

function formatTime(value: string | null | undefined, language: string): string {
  return value ? new Date(value).toLocaleString(language) : '-';
}

/** 库存卡片排序：品质从金到白（默认），或数量从多到少（各星级加起来） */
type StockSort = 'quality' | 'count';

/** 卡片底色和游戏里食材的品质底色一致：白、蓝、紫、金 */
const QUALITY_CLASS: Record<MaterialQuality, string> = {
  0: 'border-border/70 bg-bg-elevated',
  1: 'mp-cook-thumb-normal',
  2: 'mp-cook-thumb-purple',
  3: 'mp-cook-thumb-gold',
};

function compareRows(sort: StockSort) {
  return (a: StockRow, b: StockRow) =>
    sort === 'quality'
      ? b.quality - a.quality || b.total - a.total || a.name.localeCompare(b.name)
      : b.total - a.total || b.quality - a.quality || a.name.localeCompare(b.name);
}

/** 修改库存时卡片不按数量换位置，免得改完一格卡片跳走 */
function compareWhileEditing(a: StockRow, b: StockRow) {
  return b.quality - a.quality || a.name.localeCompare(b.name);
}

/** 扫描库存：交给智能体在自由烹饪里逐屏读取，扫描中可以停止 */
function ScanInventoryButton() {
  const { t } = useTranslation();
  const kind = useCuisineScan((state) => state.kind);
  const stopping = useCuisineScan((state) => state.stopping);
  const message = useCuisineScan((state) => (state.messageKind === 'inventory' ? state.message : ''));
  const available = cuisineScanAvailable();
  const note = !available ? t('cookingWorkbench.inventoryScanDesktopOnly') : message;
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      {kind === 'inventory' ? (
        <button
          type="button"
          onClick={stopCuisineScan}
          disabled={stopping}
          className={clsx('mp-btn mp-btn-sm shrink-0', stopping ? 'mp-btn-warn' : 'mp-btn-danger')}
          data-cooking-inventory-scan="running"
        >
          {stopping ? <Loader2 className="w-3.5 h-3.5 shrink-0 animate-spin" /> : <Square className="w-3.5 h-3.5 shrink-0" />}
          {stopping ? t('taskList.stoppingTasks') : t('cookingWorkbench.inventoryScanStop')}
        </button>
      ) : (
        <button
          type="button"
          onClick={() => void startInventoryScan()}
          disabled={!available || kind !== null}
          data-mp-tooltip={t('cookingWorkbench.inventoryScanHint')}
          className="mp-btn mp-btn-sm shrink-0"
          data-cooking-inventory-scan
        >
          <ScanLine className="w-3.5 h-3.5 shrink-0 text-accent" />
          {t('cookingWorkbench.inventoryScan')}
        </button>
      )}
      {note && <span className="text-caption text-text-muted" role="status">{note}</span>}
    </span>
  );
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

/** 没认出的格子：底色是格子的品质，漏检的位置没有品质 */
function UnresolvedChip({ group }: { group: UnresolvedGroup }) {
  const { t, i18n } = useTranslation();
  const { stack, cells } = group;
  const name = stack.name ? cookingMaterialName(stack.material ?? '', stack.name, i18n.language) : '';
  const label =
    stack.rank === null
      ? t('cookingWorkbench.inventoryUnresolvedSlot')
      : [stack.stars ? '★'.repeat(stack.stars) : '', name, stack.count === null ? '×?' : `×${stack.count}`]
          .filter(Boolean)
          .join(' ');
  return (
    <span
      className={clsx(
        'inline-flex items-center gap-1 rounded-md border px-2 py-1 text-caption text-text-secondary tabular-nums',
        stack.rank === null ? 'border-dashed border-border bg-bg-elevated' : QUALITY_CLASS[stack.rank],
      )}
      data-stock-unresolved={stack.rank ?? 'slot'}
    >
      {label}
      {cells > 1 && <span className="opacity-75">· {t('cookingWorkbench.inventoryUnresolvedCells', { count: cells })}</span>}
    </span>
  );
}

/** 库存面板：按材料分类显示库存数量。库存够做哪些菜在菜谱页用「库存可做」筛选 */
export function CookingInventoryPanel({ inventory }: { inventory: CuisineInventory | null }) {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? i18n.language;
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<StockSort>('quality');
  const [editing, setEditing] = useState(false);

  const groups = useMemo(() => {
    const rows: StockRow[] = [...stockLevels(inventory)].map(([id, levels]) => {
      const material = getMaterialById(Number(id));
      const item = cookingItems[id];
      const zhName = material?.name ?? item?.name ?? id;
      const total = sum(levels.counts);
      return {
        id,
        zhName,
        name: cookingMaterialName(id, zhName, language),
        category: material?.category ?? 'other',
        quality: material?.quality ?? ((item?.quality ?? 0) as MaterialQuality),
        levels,
        total,
        state: total > 0 ? 'counted' : sum(levels.carried) > 0 ? 'carried' : 'unknown',
      };
    });
    // 修改时也列出数量都是 0 的食材，改成 0 的卡片不会立刻消失；搜索支持中文名的全拼、首字母和中拼混输
    const shown = (row: StockRow) =>
      (editing || row.total > 0 || sum(row.levels.carried) > 0 || row.levels.unknown.some(Boolean) || row.levels.unknownStars) &&
      matchesPinyinQuery(query, row.zhName, row.name);
    const visible = rows.filter(shown);
    const order = editing ? compareWhileEditing : compareRows(sort);
    return CATEGORY_ORDER.map((category) => ({
      category,
      rows: visible.filter((row) => row.category === category).sort(order),
    })).filter((group) => group.rows.length > 0);
  }, [inventory, query, language, sort, editing]);

  const unresolved = useMemo(() => {
    const merged = new Map<string, UnresolvedGroup>();
    for (const stack of unresolvedStacks(inventory)) {
      if (stack.material) continue; // 认出了食材的，在它那一行显示「?」
      if (query.trim() && !matchesPinyinQuery(query, stack.name)) continue;
      const key = `${stack.rank}|${stack.stars}|${stack.count}|${stack.name ?? ''}`;
      const group = merged.get(key);
      if (group) group.cells += 1;
      else merged.set(key, { key, stack, cells: 1 });
    }
    return [...merged.values()].sort(
      (a, b) => (b.stack.rank ?? -1) - (a.stack.rank ?? -1) || b.stack.stars - a.stack.stars || b.cells - a.cells,
    );
  }, [inventory, query]);

  if (!inventory) {
    return (
      <section className="shrink-0 py-10 flex flex-col items-center gap-2 text-center" data-cooking-inventory="empty">
        <PackageOpen className="h-8 w-8 text-text-muted" />
        <h3 className="text-sm font-bold text-text-primary">{t('cookingWorkbench.inventoryEmptyTitle')}</h3>
        <p className="max-w-[520px] text-xs text-text-secondary">{t('cookingWorkbench.inventoryEmptyDesc')}</p>
        <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
          <ScanInventoryButton />
          <AddStockItem inventory={null} onAdded={() => setEditing(true)} />
        </div>
      </section>
    );
  }

  const materialCount = Object.values(inventory.items).filter((counts) => counts.some((count) => count > 0)).length;
  const partial = isPartial(inventory);
  const carriedAt = formatTime(inventory.carried_at, language);
  const unresolvedCount = unresolvedStacks(inventory).length;

  return (
    // 库存页只有这一块内容，不再套卡片；shrink-0 让外层滚动区正常滚动
    <section className="shrink-0 space-y-3" data-cooking-inventory="loaded">
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="text-sm font-bold text-text-primary">
          {t('cookingWorkbench.inventoryTitle', { count: materialCount })}
        </h3>
        <span className="text-xs text-text-secondary">
          {t(inventory.source === 'scan' ? 'cookingWorkbench.inventorySourceScan' : 'cookingWorkbench.inventorySourceManual', {
            time: formatTime(inventory.updated_at, language),
          })}
        </span>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <ScanInventoryButton />
          <button
            type="button"
            onClick={() => setEditing((value) => !value)}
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
            onChange={setSort}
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
          onChange={setQuery}
          placeholder={t('cookingWorkbench.inventorySearch')}
          clear={{ label: t('cookingWorkbench.clearSearch'), onClick: () => setQuery('') }}
        />
      </div>
      {editing && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2" data-cooking-inventory-editing>
          <AddStockItem inventory={inventory} />
          <span className="text-caption text-text-muted">{t('cookingWorkbench.inventoryEditHint')}</span>
        </div>
      )}
      {(partial || unresolvedCount > 0) && (
        <div className="space-y-1 text-xs text-text-secondary" data-cooking-inventory-notes>
          {partial && (
            <p className="text-warning" data-cooking-inventory-partial>
              {inventory.carried && Object.keys(inventory.carried).length > 0
                ? t('cookingWorkbench.inventoryPartial', { time: carriedAt })
                : t('cookingWorkbench.inventoryPartialNoCarried')}
            </p>
          )}
          {unresolvedCount > 0 && <p>{t('cookingWorkbench.inventoryUnresolvedNote', { count: unresolvedCount })}</p>}
        </div>
      )}
      {groups.map((group) => (
        <div key={group.category} className="space-y-1.5">
          <div className="text-xs font-semibold text-text-secondary">
            {t(`cookingWorkbench.materialCategory.${group.category}`)}
            <span className="ml-1 tabular-nums opacity-75">{group.rows.length}</span>
          </div>
          <div
            className={clsx(
              'grid gap-1.5',
              editing ? 'grid-cols-[repeat(auto-fill,minmax(232px,1fr))]' : 'grid-cols-[repeat(auto-fill,minmax(188px,1fr))]',
            )}
          >
            {group.rows.map((row) => (
              <div
                key={row.id}
                className={clsx('flex items-center gap-2 rounded-md border px-2 py-1.5', QUALITY_CLASS[row.quality])}
                data-stock-item={row.id}
                data-quality={row.quality}
                data-stock-state={row.state}
              >
                <HandbookItemIcon name={cookingItems[row.id]?.name ?? row.name} size={28} />
                <div className={clsx('min-w-0 flex-1 truncate text-xs font-semibold text-text-primary', row.state === 'carried' && 'opacity-60')}>
                  {row.name}
                </div>
                {editing ? (
                  <StockItemEditor id={row.id} name={row.name} counts={row.levels.counts} carried={row.levels.carried} />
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
                          <LevelCount count={count} carried={carried} unknown={unknown} carriedAt={carriedAt} />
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
                      carriedAt={carriedAt}
                    />
                  </span>
                )}
              </div>
            ))}
          </div>
        </div>
      ))}
      {unresolved.length > 0 && (
        <div className="space-y-1.5" data-cooking-inventory-unresolved>
          <div className="text-xs font-semibold text-text-secondary">
            {t('cookingWorkbench.inventoryUnresolvedTitle')}
            <span className="ml-1 tabular-nums opacity-75">{unresolved.reduce((total, group) => total + group.cells, 0)}</span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {unresolved.map((group) => (
              <UnresolvedChip key={group.key} group={group} />
            ))}
          </div>
        </div>
      )}
      {groups.length === 0 && unresolved.length === 0 && (
        <p className="text-xs text-text-secondary">{t('cookingWorkbench.noMatch')}</p>
      )}
    </section>
  );
}
