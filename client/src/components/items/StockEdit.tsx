/**
 * 库存手动修改：改一种食材各星级的数量、删掉一种，或添加库存里没有的食材。
 * 每次只改一种，写进页面上那个账号的背包，来源记为手动。
 */
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import { useTranslation } from 'react-i18next';
import { ChevronDown, Plus, Trash2 } from 'lucide-react';
import { HandbookItemIcon } from './HandbookItemIcon';
import { SearchInput } from '@/components/ui/SearchInput';
import { setMaterialCount } from '@/records/inventory/store';
import { cookingItems } from '@/catalog/handbookCooking';
import { cookingMaterialName } from '@/catalog/cookingMaterialName';
import { getMaterialById, type MaterialCategory } from '@/catalog/materialPrices';
import { matchesPinyinQuery } from '@/utils/pinyinSearch';
import { knownCounts, shownItem, type EnteredCounts, type Inventory, type ShownItem } from '@/records/inventory';

const MAX_COUNT = 999_999;

/** 添加列表的分组顺序（只有能做菜的食材） */
const PICK_ORDER: (MaterialCategory | 'other')[] = ['aquatic', 'coastal', 'crop', 'flower', 'forage', 'material', 'other'];

function parseCount(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return value <= MAX_COUNT ? value : null;
}

/**
 * 输入框里填过的数量，没改的和填错的那一级是 null。不知道有几个的那一级（`counts` 里是 null，框空着）
 * 填了就算，哪怕填的是 0，或者和提示的旧数量一样。
 */
export function draftsToCounts(drafts: readonly string[], counts: readonly (number | null)[]): (number | null)[] {
  return drafts.map((draft, index) => {
    const count = parseCount(draft);
    return count === counts[index] ? null : count;
  });
}

/**
 * 各星级的数量输入，从上到下 3 星、2 星、1 星，和只读卡片一致；没有星级时只有一个框。
 * 失焦或回车时提交填过的那几级，填错的框退回原值。不知道有几个的那一级（null）框是空的，
 * 提示沿用的旧数量（`hints`），没有就写「?」；不填就保持原样，不会被当成手动确认。
 * 数量变了（刚提交的存好了，或者在别的页面改了）时照着变，正在填的那一级留着。
 */
function CountFields({
  name,
  counts,
  hints = [],
  onCommit,
  onSubmit,
}: {
  name: string;
  counts: readonly (number | null)[];
  hints?: readonly number[];
  /** 填过的数量，没改的那一级是 null */
  onCommit: (entered: (number | null)[]) => void;
  onSubmit?: (entered: (number | null)[]) => void;
}) {
  const { t } = useTranslation();
  const initial = () => counts.map((count) => (count === null ? '' : String(count)));
  const [drafts, setDrafts] = useState(initial);
  /** 正在填的那一级；离开就提交，所以最多一级 */
  const typing = useRef<number | null>(null);
  const key = `${counts.join(',')}|${hints.join(',')}`;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => setDrafts((shown) => initial().map((count, index) => (index === typing.current ? shown[index] : count))), [key]);

  const commit = () => {
    typing.current = null;
    const entered = draftsToCounts(drafts, counts);
    setDrafts(initial().map((draft, index) => String(entered[index] ?? draft)));
    onCommit(entered);
    return entered;
  };

  const field = (index: number) => (
    <input
      type="number"
      inputMode="numeric"
      min={0}
      max={MAX_COUNT}
      value={drafts[index] ?? ''}
      placeholder={counts[index] === null ? String(hints[index] || '?') : undefined}
      data-mp-tooltip={counts[index] === null && hints[index] ? t('cookingWorkbench.inventoryCarriedHint', { count: hints[index] }) : undefined}
      onChange={(event) => {
        typing.current = index;
        setDrafts((prev) => prev.map((value, i) => (i === index ? event.target.value : value)));
      }}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          const entered = commit();
          onSubmit?.(entered);
        } else if (event.key === 'Escape') {
          typing.current = null;
          setDrafts(initial());
        }
      }}
      aria-label={
        counts.length > 1
          ? t('cookingWorkbench.inventoryCountStars', { name, stars: index + 1 })
          : t('cookingWorkbench.inventoryCount', { name })
      }
      className="h-5 w-[58px] rounded-xs border border-border-strong bg-bg-elevated px-1 text-right text-caption text-text-primary tabular-nums focus:border-accent focus-visible:outline-2 focus-visible:outline-accent"
      data-stock-count={index + 1}
    />
  );

  if (counts.length <= 1) return <span className="shrink-0">{field(0)}</span>;
  return (
    <div className="grid shrink-0 grid-cols-[auto_auto] items-center gap-x-1 gap-y-0.5 text-caption leading-[14px] text-text-secondary">
      {counts
        .map((_, index) => index)
        .reverse()
        .map((index) => (
          <Fragment key={index}>
            <span className="text-right tracking-[-1px]">{'★'.repeat(index + 1)}</span>
            {field(index)}
          </Fragment>
        ))}
    </div>
  );
}

/** 库存卡片的编辑状态：数量输入和删除按钮。`counts` 里不知道有几个的是 null。`onChange` 存填过的数量，不传时照填的存 */
export function StockItemEditor({ id, name, counts, old, onChange, removable = true }: {
  id: string;
  name: string;
  counts: (number | null)[];
  /** 以前的旧数量，填的时候作提示；没有时是 0 */
  old?: number[];
  onChange?: (id: string, counts: EnteredCounts) => void;
  removable?: boolean;
}) {
  const { t } = useTranslation();
  const save = onChange ?? setMaterialCount;
  return (
    <>
      <CountFields
        name={name}
        counts={counts}
        hints={old}
        onCommit={(entered) => {
          if (entered.some((count) => count !== null)) void save(id, entered);
        }}
      />
      <button
        type="button"
        onClick={() => void save(id, null)}
        aria-label={t('cookingWorkbench.inventoryRemove', { name })}
        data-mp-tooltip=""
        className={clsx('shrink-0 rounded-xs p-0.5 text-text-muted hover:bg-bg-hover hover:text-error', !removable && 'invisible')}
        data-stock-remove={id}
      >
        <Trash2 className="h-3.5 w-3.5" />
      </button>
    </>
  );
}

interface Candidate {
  id: string;
  zhName: string;
  name: string;
  category: MaterialCategory | 'other';
}

/** 添加食材：搜索或展开列表挑一种库存里没有的，填好数量再添加 */
export function AddStockItem({ inventory, onAdded }: { inventory: Inventory; onAdded?: () => void }) {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? i18n.language;
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<{ id: string; shown: ShownItem } | null>(null);
  // 点「添加」前输入框先失焦提交，这里记下最新填的数量
  const pickedCounts = useRef<(number | null)[]>([]);

  const candidates = useMemo<Candidate[]>(
    () =>
      Object.entries(cookingItems).map(([id, item]) => {
        const material = getMaterialById(Number(id));
        return {
          id,
          zhName: item.name,
          name: cookingMaterialName(id, item.name, language),
          category: material?.category ?? 'other',
        };
      }),
    [language],
  );

  const groups = useMemo(() => {
    // 和库存搜索一样：中文名、当前语言的名字，以及中文名的全拼、首字母和中拼混输
    const matches = candidates.filter((item) => !knownCounts(inventory, item.id).some(Boolean) && matchesPinyinQuery(query, item.zhName, item.name));
    return PICK_ORDER.map((category) => ({
      category,
      items: matches.filter((item) => item.category === category).sort((a, b) => a.name.localeCompare(b.name)),
    })).filter((group) => group.items.length > 0);
  }, [candidates, inventory, query]);

  const add = (counts = pickedCounts.current) => {
    // 全是 0 的食材不显示在库存里，等填了数量再添加
    if (!picked || !counts.some(Boolean)) return;
    void setMaterialCount(picked.id, counts);
    setPicked(null);
    setQuery('');
    onAdded?.();
  };

  if (picked) {
    const zhName = cookingItems[picked.id]?.name;
    const name = cookingMaterialName(picked.id, zhName ?? picked.id, language);
    return (
      <div
        className="mp-surface flex w-full flex-wrap items-center gap-2 px-2 py-1.5 sm:w-auto"
        data-stock-add-draft={picked.id}
      >
        <HandbookItemIcon name={zhName ?? name} size={28} />
        <span className="min-w-0 truncate text-xs font-semibold text-text-primary">{name}</span>
        <CountFields
          name={name}
          counts={picked.shown.counts}
          hints={picked.shown.hints}
          onCommit={(counts) => {
            pickedCounts.current = counts;
          }}
          onSubmit={add}
        />
        <button type="button" onClick={() => add()} className="mp-btn mp-btn-sm" data-stock-add-confirm>
          <Plus className="h-3.5 w-3.5 text-accent" />
          {t('cookingWorkbench.inventoryAddConfirm')}
        </button>
        <button type="button" onClick={() => setPicked(null)} className="mp-btn mp-btn-sm mp-btn-ghost">
          {t('common.cancel')}
        </button>
      </div>
    );
  }

  return (
    <div
      className="relative w-full sm:w-[260px]"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <div className="flex items-center gap-1">
        <SearchInput
          className="min-w-0 flex-1"
          type="text"
          value={query}
          onFocus={() => setOpen(true)}
          onChange={(value) => {
            setQuery(value);
            setOpen(true);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') setOpen(false);
          }}
          placeholder={t('cookingWorkbench.inventoryAdd')}
          clear={{ label: t('cookingWorkbench.clearSearch'), onClick: () => setQuery('') }}
          data-stock-add-search
        />
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          aria-label={t('cookingWorkbench.inventoryAddBrowse')}
          aria-expanded={open}
          data-mp-tooltip=""
          className="mp-icon-btn"
        >
          <ChevronDown className={clsx('h-4 w-4 transition-transform', open && 'rotate-180')} />
        </button>
      </div>
      {open && (
        <div className="absolute left-0 right-0 top-9 z-20 max-h-[360px] overflow-auto rounded-md border border-border bg-bg-elevated py-1 text-left shadow-lg">
          {groups.length === 0 && <p className="px-3 py-2 text-xs text-text-secondary">{t('cookingWorkbench.noMatch')}</p>}
          {groups.map((group) => (
            <div key={group.category}>
              <div className="sticky top-0 bg-bg-elevated px-2.5 pb-0.5 pt-1.5 text-caption font-semibold text-text-muted">
                {t(`cookingWorkbench.materialCategory.${group.category}`)}
                <span className="ml-1 tabular-nums opacity-75">{group.items.length}</span>
              </div>
              {group.items.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    pickedCounts.current = [];
                    setPicked({ id: item.id, shown: shownItem(inventory, item.id) });
                    setOpen(false);
                  }}
                  className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-xs hover:bg-bg-hover"
                  data-stock-add-result={item.id}
                >
                  <HandbookItemIcon name={item.zhName} size={22} />
                  <span className="min-w-0 flex-1 truncate font-semibold text-text-primary">{item.name}</span>
                  <Plus className="h-3.5 w-3.5 shrink-0 text-accent" />
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
