import { useMemo, useState } from 'react';
import clsx from 'clsx';
import { useTranslation } from 'react-i18next';
import { Loader2, PackageOpen, ScanLine, Square } from 'lucide-react';
import { AddStockItem } from './CookingInventoryEdit';
import { bagTime } from './living/BagControls';
import { compareStock, isStocked, StockGroup, stockQualityClass, stockRow, StockToolbar, type StockRow, type StockSort } from './StockCards';
import type { CuisineInventory, UnresolvedStack } from '@/services/cuisineRecordService';
import { cuisineScanAvailable, startInventoryScan, stopCuisineScan, useCuisineScan } from '@/services/cuisineScanService';
import { isPartial, stockLevels, unresolvedStacks } from '@/utils/cuisineInventory';
import { getMaterialById, type MaterialCategory, type MaterialQuality } from '@/utils/materialPrices';
import { cookingItems } from '@/utils/handbookCooking';
import { cookingMaterialName } from '@/utils/cookingMaterialName';
import { matchesPinyinQuery } from '@/utils/pinyinSearch';

const CATEGORY_ORDER: (MaterialCategory | 'other')[] = [
  'aquatic', 'coastal', 'terrestrial', 'crop', 'flower', 'forage', 'env_plant', 'material', 'other',
];

interface CookingStockRow extends StockRow {
  category: MaterialCategory | 'other';
}

/** 没认出是哪种食材的格子，相同的合在一起 */
interface UnresolvedGroup {
  key: string;
  stack: UnresolvedStack;
  cells: number;
}

function formatTime(value: string | null | undefined, language: string): string {
  return value ? bagTime(Date.parse(value), language) : '-';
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
        stack.rank === null ? 'border-dashed border-border bg-bg-elevated' : stockQualityClass(stack.rank),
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
    const carriedAt = formatTime(inventory?.carried_at, language);
    const rows: CookingStockRow[] = [...stockLevels(inventory)].map(([id, levels]) => {
      const material = getMaterialById(Number(id));
      const item = cookingItems[id];
      const zhName = material?.name ?? item?.name ?? id;
      return {
        ...stockRow({
          id,
          zhName,
          name: cookingMaterialName(id, zhName, language),
          quality: material?.quality ?? ((item?.quality ?? 0) as MaterialQuality),
          levels,
          carriedAt,
        }),
        category: material?.category ?? 'other',
      };
    });
    // 修改时也列出数量都是 0 的食材，改成 0 的卡片不会立刻消失；搜索支持中文名的全拼、首字母和中拼混输
    const shown = (row: StockRow) =>
      (editing || isStocked(row)) &&
      matchesPinyinQuery(query, row.zhName, row.name);
    const visible = rows.filter(shown);
    const order = compareStock(sort, editing);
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
        <StockToolbar
          editing={editing}
          onEditing={setEditing}
          sort={sort}
          onSort={setSort}
          query={query}
          onQuery={setQuery}
        >
          <ScanInventoryButton />
        </StockToolbar>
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
        <StockGroup
          key={group.category}
          label={t(`cookingWorkbench.materialCategory.${group.category}`)}
          rows={group.rows}
          editing={editing}
        />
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
