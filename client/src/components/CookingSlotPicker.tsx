import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { Check, ChevronDown, Search } from 'lucide-react';
import {
  getMaterialCookingCost,
  searchMaterials,
  type MaterialPriceEntry,
} from '@/utils/materialPrices';
import { formatMaterialCost, getSlotLabel, type IngredientSlot } from '@/utils/cuisineRecipes';

/**
 * 料理卡片上的可点击槽位：默认展示槽位名（最低价口径），
 * 点击弹出可搜索下拉（中文名 / 全拼 / 拼音首字母），可为该槽位指定具体材料。
 */
export function CookingSlotPicker({
  slot,
  candidates,
  selectedId,
  missing = false,
  onSelect,
}: {
  slot: IngredientSlot;
  candidates: readonly MaterialPriceEntry[];
  selectedId: number | null;
  missing?: boolean;
  onSelect: (materialId: number | null) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const selected = useMemo(
    () => candidates.find((c) => c.id === selectedId) ?? null,
    [candidates, selectedId],
  );

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent | TouchEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('touchstart', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    // 打开时聚焦搜索框并清空上次搜索
    inputRef.current?.focus();
    setQuery('');
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('touchstart', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const pool = q ? searchMaterials(query, candidates) : candidates;
    return [...pool].sort(
      (a, b) =>
        getMaterialCookingCost(a) - getMaterialCookingCost(b) ||
        a.pinyin.localeCompare(b.pinyin),
    );
  }, [query, candidates]);

  const pick = (materialId: number | null) => {
    onSelect(materialId);
    setOpen(false);
  };

  const slotName = getSlotLabel(slot);

  return (
    <div ref={rootRef} className="relative inline-flex">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={t('cookingWorkbench.slotPickerOpenAria', { slot: slotName })}
        className={clsx(
          'inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-xs font-medium transition-colors',
          missing
            ? 'border-warning/55 bg-warning/15 text-warning font-semibold'
            : selected
              ? 'border-accent/55 bg-accent/12 text-text-primary hover:border-accent'
              : slot.quality === 'gold'
                ? 'border-amber-500/40 bg-amber-500/10 text-text-primary hover:border-accent/50'
                : slot.quality === 'purple'
                  ? 'border-purple-500/35 bg-purple-500/10 text-text-primary hover:border-accent/50'
                  : 'border-border/80 bg-bg-secondary text-text-primary hover:border-accent/50 hover:bg-bg-hover',
        )}
      >
        <span className={clsx(selected && 'font-semibold')}>{selected ? selected.name : slotName}</span>
        {slot.quality === 'purple' && (
          <span className="rounded bg-purple-500/20 px-1 py-0.5 text-[10px] font-bold leading-none text-purple-700 dark:text-purple-300">
            {t('cookingWorkbench.purpleShort')}
          </span>
        )}
        {slot.quality === 'gold' && (
          <span className="rounded bg-amber-500/25 px-1 py-0.5 text-[10px] font-bold leading-none text-amber-700 dark:text-amber-300">
            {t('cookingWorkbench.goldShort')}
          </span>
        )}
        {selected && (
          <span className="rounded bg-accent/18 px-1 py-0.5 text-[10px] font-bold leading-none text-accent">
            {t('cookingWorkbench.slotPickerCustomized')}
          </span>
        )}
        <ChevronDown
          className={clsx('h-3 w-3 shrink-0 text-text-muted transition-transform', open && 'rotate-180')}
        />
      </button>

      {open && (
        <div className="absolute left-0 top-full z-40 mt-1 w-80 max-w-[calc(100vw-3rem)] overflow-hidden rounded-xl border border-border bg-bg-primary shadow-xl">
          <div className="relative border-b border-border/70 p-2">
            <Search className="pointer-events-none absolute left-4 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-text-muted" />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('cookingWorkbench.slotPickerSearchPlaceholder')}
              className="w-full rounded-lg border border-border bg-bg-secondary py-1.5 pl-7 pr-2 text-xs text-text-primary placeholder:text-text-muted focus:border-accent focus:outline-none"
            />
          </div>
          <div className="max-h-64 overflow-y-auto p-1" role="listbox">
            <button
              type="button"
              role="option"
              aria-selected={selectedId === null}
              onClick={() => pick(null)}
              className={clsx(
                'flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors',
                selectedId === null
                  ? 'bg-accent/15 font-semibold text-accent'
                  : 'text-text-secondary hover:bg-bg-hover hover:text-text-primary',
              )}
            >
              <span>{t('cookingWorkbench.slotPickerUnspecified')}</span>
              {selectedId === null && <Check className="h-3.5 w-3.5 shrink-0" />}
            </button>
            {filtered.map((entry) => {
              const active = entry.id === selectedId;
              return (
                <button
                  key={entry.id}
                  type="button"
                  role="option"
                  aria-selected={active}
                  onClick={() => pick(entry.id)}
                  className={clsx(
                    'flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors',
                    active
                      ? 'bg-accent/15 font-semibold text-accent'
                      : 'text-text-secondary hover:bg-bg-hover hover:text-text-primary',
                  )}
                >
                  <span className="truncate">
                    {entry.name}
                    {entry.quality === 2 && (
                      <span className="ml-1 rounded bg-purple-500/20 px-1 py-0.5 text-[10px] font-bold leading-none text-purple-700 dark:text-purple-300">
                        {t('cookingWorkbench.purpleShort')}
                      </span>
                    )}
                    {entry.quality === 3 && (
                      <span className="ml-1 rounded bg-amber-500/25 px-1 py-0.5 text-[10px] font-bold leading-none text-amber-700 dark:text-amber-300">
                        {t('cookingWorkbench.goldShort')}
                      </span>
                    )}
                  </span>
                  <span className="flex shrink-0 items-center gap-1 tabular-nums">
                    <span className="text-text-muted">
                      {t('cookingWorkbench.priceLabel', {
                        price: formatMaterialCost(getMaterialCookingCost(entry)),
                      })}
                    </span>
                    {active && <Check className="h-3.5 w-3.5 shrink-0" />}
                  </span>
                </button>
              );
            })}
            {filtered.length === 0 && (
              <p className="px-2.5 py-3 text-center text-xs text-text-muted">
                {t('cookingWorkbench.slotPickerEmpty')}
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
