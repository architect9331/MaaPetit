/** 家具页的「材料库存」页签：能用来做家具的材料各有多少，扫描背包读进来，也可以手动改 */
import { useMemo, useState } from 'react';
import { PackageOpen, Pencil } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { lastRead } from '@/records/account';
import { setMaterialCount, useBackpack } from '@/records/inventory/store';
import { certainCount, heldCount, isStocked, noneOf, recordedIds, type EnteredCounts } from '@/records/inventory';
import { CRAFT_MATERIAL_CATEGORIES, CRAFT_MATERIAL_TABS, craftMaterials } from '@/catalog/craftMaterials';
import { livingMaterialName, type LivingCatalog } from '@/catalog/livingCatalog';
import { getMaterialById } from '@/catalog/materialPrices';
import { matchesPinyinQuery } from '@/utils/pinyinSearch';
import { compareStock, StockGroup, stockRow, StockToolbar, type StockSort } from '@/components/items/StockCards';
import { BackpackControls, SECTION_LABELS } from '@/components/items/BackpackControls';
import { timeText } from '@/utils/uiText';

export function MaterialStockPanel({ catalog }: { catalog: LivingCatalog }) {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? i18n.language;
  // 读不出来时照以前的显示，或者什么也不知道，页头下面说
  const backpack = useBackpack(lastRead);
  const inventory = backpack?.inventory ?? null;
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<StockSort>('quality');
  const [editing, setEditing] = useState(false);
  // 没存下时重新显示存着的数量
  const [failures, setFailures] = useState(0);
  const materials = useMemo(() => craftMaterials(catalog), [catalog]);

  const rows = useMemo(() => materials.map(({ id, name, category, quality }) => ({
    ...stockRow(inventory, { id, zhName: name, name: livingMaterialName(name, language), quality }),
    category,
  })), [materials, inventory, language]);
  const groups = useMemo(() => {
    // 修改时列出全部材料，没有的直接填数量
    const visible = rows.filter((row) => (editing || isStocked(row)) && matchesPinyinQuery(query, row.zhName, row.name));
    const order = compareStock(sort, editing);
    return CRAFT_MATERIAL_CATEGORIES
      .map((category) => ({ category, rows: visible.filter((row) => row.category === category).sort(order) }))
      .filter((group) => group.rows.length > 0);
  }, [rows, query, sort, editing]);

  const held = rows.filter(isStocked).length;
  const tabs = CRAFT_MATERIAL_TABS.map((key) => ({ key, name: t(SECTION_LABELS[key]), scan: inventory?.looks[key] }));
  // 哪一种都说得准没有，才说一种也没有。活动用的「新春红包封面」不在材料表里，哪个页签都说不准它，不算
  const sure = materials.every(({ id }) => certainCount(heldCount(inventory, id)) === 0 || !getMaterialById(Number(id)));
  const doubts = tabs.map(({ key, name, scan }) => {
    const said = scan && [scan.whole === false && t('bag.partial'), scan.unknown > 0 && t('bag.unknown', { count: scan.unknown })].filter(Boolean);
    return said?.length ? <p key={key} className="text-xs text-warning">{[name, ...said].join(' · ')}</p> : null;
  });
  // 识别到账号以前记下的又没有转过来，这个账号还没有木头、石头这些：「种植及材料」没扫描过，也没填过。做菜的材料可能是在灶台读到的，不算
  const recorded = new Set(recordedIds(inventory));
  const hasOwn = inventory?.looks.planting || materials.some(({ id }) => recorded.has(id) && !getMaterialById(Number(id))?.cookingTags?.length);
  const left = backpack?.before_account && !hasOwn && (
    <p className="text-xs text-text-secondary">{t('materialStock.beforeAccount')}</p>
  );
  // 这里点删除是「没有了」：列出的材料总在，不是不记它
  const save = async (id: string, counts: EnteredCounts) => {
    if (!(await setMaterialCount(id, counts ?? noneOf(id)))) setFailures((count) => count + 1);
  };

  if (!held && !sure && !editing) {
    return (
      <section className="flex shrink-0 flex-col items-center gap-2 py-10 text-center" data-material-stock="empty">
        <PackageOpen className="h-8 w-8 text-text-muted" />
        <h3 className="text-sm font-bold text-text-primary">{t('materialStock.emptyTitle')}</h3>
        {backpack && <p className="max-w-[520px] text-balance text-xs text-text-secondary">{t('materialStock.emptyDesc')}</p>}
        {doubts}
        {left}
        <div key="scan" className="mt-1 flex flex-wrap items-center justify-center gap-2">
          <BackpackControls section={CRAFT_MATERIAL_TABS} />
          {backpack && (
            <button type="button" className="mp-btn mp-btn-sm" onClick={() => setEditing(true)} data-material-stock-fill>
              <Pencil className="h-3.5 w-3.5 shrink-0 text-accent" />
              {t('materialStock.fill')}
            </button>
          )}
        </div>
      </section>
    );
  }

  return (
    <section className="shrink-0 space-y-3" data-material-stock="loaded">
      {/* 从空页面开始的扫描读到材料后换成这一页，它的窗口和进度要留着：按钮只是藏起来 */}
      <div key="scan" hidden><BackpackControls section={CRAFT_MATERIAL_TABS} /></div>
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="text-sm font-bold text-text-primary" data-mp-tooltip={t('materialStock.heldNote')}>{t('materialStock.held', { count: held, total: materials.length })}</h3>
        <span className="text-xs text-text-secondary">
          {tabs.map(({ key, name, scan }) => (
            <span key={key} className="mr-3 inline-block" data-material-tab={key}>
              {`${name} · ${scan ? t('bag.scannedAt', { time: timeText(scan.at) }) : t('materialStock.notScanned')}`}
            </span>
          ))}
        </span>
        <StockToolbar editing={editing} onEditing={setEditing} sort={sort} onSort={setSort} query={query} onQuery={setQuery} />
      </div>
      {editing && <p className="text-caption text-text-muted">{t('materialStock.editHint')}</p>}
      {doubts}
      {left}
      {groups.map(({ category, rows: cards }) => (
        <StockGroup
          key={`${category}-${failures}`}
          account={backpack?.accountKey ?? null}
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
