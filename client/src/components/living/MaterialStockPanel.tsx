/** 家具页的「材料库存」页签：能用来做家具的材料各有多少，扫描背包读进来，也可以手动改 */
import { useMemo, useState } from 'react';
import { PackageOpen, Pencil } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { setMaterialCount, useBag } from '@/services/bagService';
import { CRAFT_MATERIAL_CATEGORIES, CRAFT_MATERIAL_TABS, craftMaterials, craftStock } from '@/utils/craftMaterials';
import { livingMaterialName, type LivingCatalog } from '@/utils/livingCatalog';
import { matchesPinyinQuery } from '@/utils/pinyinSearch';
import { compareStock, isStocked, StockGroup, stockRow, StockToolbar, type StockSort } from '../StockCards';
import { BagControls, bagTime, SECTION_LABELS } from './BagControls';

export function MaterialStockPanel({ catalog }: { catalog: LivingCatalog }) {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? i18n.language;
  const { shelves, ingredients, loadFailed } = useBag();
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<StockSort>('quality');
  const [editing, setEditing] = useState(false);
  // 没存下时重新显示存着的数量
  const [failures, setFailures] = useState(0);
  const materials = useMemo(() => craftMaterials(catalog), [catalog]);

  const rows = useMemo(() => {
    const stock = craftStock(materials, shelves, ingredients);
    return materials.map(({ id, name, category, quality }) => {
      const { levels, carriedAt } = stock.get(id)!;
      return {
        ...stockRow({
          id, zhName: name, name: livingMaterialName(name, language), quality, levels,
          carriedAt: carriedAt === null ? '-' : bagTime(carriedAt, language),
        }),
        category,
      };
    });
  }, [materials, shelves, ingredients, language]);
  const groups = useMemo(() => {
    // 修改时列出全部材料，没有的直接填数量
    const visible = rows.filter((row) => (editing || isStocked(row)) && matchesPinyinQuery(query, row.zhName, row.name));
    const order = compareStock(sort, editing);
    return CRAFT_MATERIAL_CATEGORIES
      .map((category) => ({ category, rows: visible.filter((row) => row.category === category).sort(order) }))
      .filter((group) => group.rows.length > 0);
  }, [rows, query, sort, editing]);

  const held = rows.filter(isStocked).length;
  const tabs = CRAFT_MATERIAL_TABS.map((key) => {
    const shelf = shelves[key];
    return { key, name: t(SECTION_LABELS[key]), shelf: shelf?.manual ? undefined : shelf };
  });
  const scanned = tabs.filter(({ shelf }) => shelf);
  const save = async (id: string, counts: number[] | null) => {
    if (!(await setMaterialCount(id, counts))) setFailures((count) => count + 1);
  };

  if (!held && !scanned.length && !editing) {
    return (
      <section className="flex shrink-0 flex-col items-center gap-2 py-10 text-center" data-material-stock="empty">
        <PackageOpen className="h-8 w-8 text-text-muted" />
        <h3 className="text-sm font-bold text-text-primary">{t('materialStock.emptyTitle')}</h3>
        <p className="max-w-[520px] text-balance text-xs text-text-secondary">{t(loadFailed ? 'bag.loadFailed' : 'materialStock.emptyDesc')}</p>
        <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
          <BagControls section={CRAFT_MATERIAL_TABS} />
          <button type="button" className="mp-btn mp-btn-sm" onClick={() => setEditing(true)} data-material-stock-fill>
            <Pencil className="h-3.5 w-3.5 shrink-0 text-accent" />
            {t('materialStock.fill')}
          </button>
        </div>
      </section>
    );
  }

  return (
    <section className="shrink-0 space-y-3" data-material-stock="loaded">
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="text-sm font-bold text-text-primary" data-mp-tooltip={t('materialStock.heldNote')}>{t('materialStock.held', { count: held, total: materials.length })}</h3>
        <span className="text-xs text-text-secondary">
          {tabs.map(({ key, name, shelf }) => (
            <span key={key} className="mr-3 inline-block" data-material-tab={key}>
              {`${name} · ${shelf ? t('bag.scannedAt', { time: bagTime(shelf.at, language) }) : t('materialStock.notScanned')}`}
            </span>
          ))}
        </span>
        <StockToolbar editing={editing} onEditing={setEditing} sort={sort} onSort={setSort} query={query} onQuery={setQuery} />
      </div>
      {editing && <p className="text-caption text-text-muted">{t('materialStock.editHint')}</p>}
      {scanned.map(({ key, name, shelf }) => Boolean(shelf?.unknown) && (
        <p key={key} className="text-xs text-warning">{`${name} · ${t('bag.unknown', { count: shelf!.unknown })}`}</p>
      ))}
      {groups.map(({ category, rows: cards }) => (
        <StockGroup
          key={`${category}-${failures}`}
          label={t(`cookingWorkbench.materialCategory.${category}`)}
          rows={cards}
          editing={editing}
          onChange={(id, counts) => void save(id, counts)}
        />
      ))}
      {groups.length === 0 && <p className="text-xs text-text-secondary">{t(query.trim() ? 'cookingWorkbench.noMatch' : 'materialStock.none')}</p>}
    </section>
  );
}
