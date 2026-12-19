/**
 * 自动做菜的方案编辑组件：选菜加入清单、每道菜的份数、轮数提示、每格食材、先解锁、上下移和删除，
 * 以及每种食材的保留数量。都是受控组件（value + onChange），工作台「自动做菜」页签用 store 驱动，
 * 自动流里「自动做菜（重构版）」的「菜谱清单」「保留数量」选项用选项值驱动，两边外观和能设的内容一样。
 *
 * 有库存记录时显示「库存约够 N 份」和每种食材的库存；inventory 为 null 时不显示。
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import clsx from 'clsx';
import { useTranslation } from 'react-i18next';
import { ArrowDown, ArrowUp, ChevronDown, KeyRound, Plus, Trash2, X } from 'lucide-react';
import { HandbookItemIcon } from './handbook/HandbookItemIcon';
import { SearchInput } from './ui/SearchInput';
import { SelectDropdown } from './ui/SelectDropdown';
import { useProficiencyLabel } from './CookingRecipeStatus';
import type { CuisineInventory } from '@/services/cuisineRecordService';
import {
  AUTO_COOK_CATEGORIES,
  AUTO_COOK_MAX_DISHES,
  AUTO_COOK_MAX_PORTIONS,
  AUTO_COOK_MAX_RESERVE,
  addPlanEntry,
  estimateServings,
  materialShortages,
  movePlanEntry,
  needsUnlock,
  plannable,
  removePlanEntry,
  roundsFor,
  setPlanMaterial,
  setPlanPortions,
  setPlanTarget,
  setReserveCount,
  slotCandidates,
  totalStock,
  unlockable,
  usableStock,
  type AutoCookPlanEntry,
  type StockLimits,
} from '@/utils/cookingAutoCookPlan';
import { cookingItems } from '@/utils/handbookCooking';
import { localizedItemName } from '@/utils/handbook';
import { CUISINE_RECIPES, getCategoryLabel, getRecipeName, getSlotLabel, type CuisineRecipe } from '@/utils/cuisineRecipes';
import type { RecipeStatusInfo } from '@/utils/cuisineRecipeStatus';

const recipeById = new Map(CUISINE_RECIPES.map((recipe) => [recipe.id, recipe]));

function StatusText({ info }: { info: RecipeStatusInfo | undefined }) {
  const { t } = useTranslation();
  const tierLabel = useProficiencyLabel();
  if (!info) return null;
  const text =
    info.status === 'unlocked'
      ? info.proficiency !== null
        ? tierLabel(info.proficiency)
        : t('cookingWorkbench.statusUnlocked')
      : t(
          info.status === 'locked'
            ? 'cookingWorkbench.statusLocked'
            : info.status === 'na'
              ? 'cookingWorkbench.statusNotApplicable'
              : 'cookingWorkbench.statusUnknown',
        );
  return <span className={clsx(info.status === 'locked' && 'text-warning')}>{text}</span>;
}

/** 食材名，按界面语言 */
function useItemName() {
  const { i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? i18n.language;
  return (id: string) => {
    const item = cookingItems[id];
    return item ? localizedItemName(item.name, item.enName, language) : id;
  };
}

/** 选菜：点开就是按分类排好的下拉列表，打字可以筛选；已解锁的排前面。只列菜谱列表里有分页签的菜 */
export function AutoCookAddRecipe({
  entries,
  statusById,
  onChange,
  disabled = false,
}: {
  entries: readonly AutoCookPlanEntry[];
  statusById: Map<string, RecipeStatusInfo>;
  onChange: (entries: AutoCookPlanEntry[]) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const planned = useMemo(() => new Set(entries.map((entry) => entry.recipe)), [entries]);
  const groups = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const rank = (recipe: CuisineRecipe) => (statusById.get(recipe.id)?.status === 'unlocked' ? 0 : 1);
    const matches = CUISINE_RECIPES.filter(
      (recipe) =>
        plannable(recipe) &&
        !planned.has(recipe.id) &&
        (!needle || recipe.name.toLowerCase().includes(needle) || getRecipeName(recipe).toLowerCase().includes(needle)),
    );
    return AUTO_COOK_CATEGORIES.map((category) => ({
      category,
      recipes: matches.filter((recipe) => recipe.category === category).sort((a, b) => rank(a) - rank(b)),
    })).filter((group) => group.recipes.length > 0);
  }, [query, statusById, planned]);
  const full = planned.size >= AUTO_COOK_MAX_DISHES;
  const blocked = full || disabled;
  // A click outside closes the list. Focus alone cannot tell: a result clicked away from the
  // list leaves focus on the page, and no blur follows.
  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => {
      if (!box.current?.contains(event.target as Node | null)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  // The buttons inside keep the focus on the search box, so leaving it with Tab still closes the list.
  const keepFocus = (event: { preventDefault: () => void }) => event.preventDefault();

  return (
    <div
      ref={box}
      className="relative w-full sm:w-[300px]"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <div className="flex items-center gap-1">
        <SearchInput
          className="min-w-0 flex-1"
          type="text"
          value={query}
          disabled={blocked}
          onFocus={() => setOpen(true)}
          onChange={(value) => {
            setQuery(value);
            setOpen(true);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') setOpen(false);
          }}
          placeholder={full ? t('cookingWorkbench.autoCookFull', { count: AUTO_COOK_MAX_DISHES }) : t('cookingWorkbench.autoCookAdd')}
          clear={{ label: t('cookingWorkbench.clearSearch'), onClick: () => setQuery('') }}
          data-autocook-search
        />
        <button
          type="button"
          disabled={blocked}
          onMouseDown={keepFocus}
          onClick={() => setOpen((value) => !value)}
          aria-label={t('cookingWorkbench.autoCookBrowse')}
          aria-expanded={open}
          data-mp-tooltip=""
          className="mp-icon-btn"
          data-autocook-browse
        >
          <ChevronDown className={clsx('h-4 w-4 transition-transform', open && 'rotate-180')} />
        </button>
      </div>
      {open && !blocked && (
        <div className="absolute left-0 right-0 top-9 z-20 max-h-[360px] overflow-auto rounded-md border border-border bg-bg-elevated py-1 shadow-lg">
          {groups.length === 0 && <p className="px-3 py-2 text-xs text-text-secondary">{t('cookingWorkbench.noMatch')}</p>}
          {groups.map((group) => (
            <div key={group.category}>
              <div className="sticky top-0 bg-bg-elevated px-2.5 pb-0.5 pt-1.5 text-caption font-semibold text-text-muted">
                {getCategoryLabel(group.category)}
                <span className="ml-1 tabular-nums opacity-75">{group.recipes.length}</span>
              </div>
              {group.recipes.map((recipe) => (
                <button
                  key={recipe.id}
                  type="button"
                  onMouseDown={keepFocus}
                  onClick={() => {
                    onChange(addPlanEntry(entries, recipe.id, undefined, needsUnlock(statusById.get(recipe.id), recipe) ? 'unlock' : 'cook'));
                    setQuery('');
                  }}
                  className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-xs hover:bg-bg-hover"
                  data-autocook-result={recipe.id}
                >
                  <HandbookItemIcon name={recipe.name} size={22} />
                  <span className="min-w-0 flex-1 truncate font-semibold text-text-primary">{getRecipeName(recipe)}</span>
                  <span className="shrink-0 text-caption text-text-secondary">
                    <StatusText info={statusById.get(recipe.id)} />
                    {needsUnlock(statusById.get(recipe.id), recipe) && (
                      <span className="ml-1 text-accent">· {t('cookingWorkbench.autoCookUnlock')}</span>
                    )}
                  </span>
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

/** 「先解锁」开关：开着时先到自由烹饪做一份来解锁，份数是解锁后再做的 */
function UnlockToggle({ on, onToggle, disabled }: { on: boolean; onToggle: () => void; disabled: boolean }) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      onClick={onToggle}
      disabled={disabled}
      aria-pressed={on}
      data-mp-tooltip={t(on ? 'cookingWorkbench.autoCookUnlockHint' : 'cookingWorkbench.autoCookUnlockOffHint')}
      className={clsx('mp-btn mp-btn-xs shrink-0', on && 'mp-btn-selected')}
      data-autocook-unlock={on ? 'on' : 'off'}
    >
      <KeyRound className="h-3 w-3" />
      {t('cookingWorkbench.autoCookUnlock')}
    </button>
  );
}

/** 每个槽位用什么食材：默认交给游戏自动放，也可以指定一种（按可用数量从多到少排） */
function SlotMaterials({ recipe, entry, inventory, limits, onSet, disabled }: {
  recipe: CuisineRecipe;
  entry: AutoCookPlanEntry;
  inventory: CuisineInventory | null;
  limits: StockLimits;
  onSet: (slot: number, material: string | null) => void;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const itemName = useItemName();
  const slots = slotCandidates(recipe);
  if (!slots.length) return null;
  const stock = (id: string) => usableStock(inventory, id, limits);
  const shortages = inventory ? materialShortages(entry, stock) : [];
  return (
    <div className="flex basis-full flex-wrap items-center gap-x-2 gap-y-1 pl-[54px] text-caption text-text-secondary">
      {slots.map((candidates, slot) => {
        const ingredient = recipe.ingredients[slot];
        const label = ingredient ? getSlotLabel(ingredient) : `${slot + 1}`;
        const options = [
          { value: '', label: t('cookingWorkbench.autoCookMaterialAuto') },
          ...[...candidates]
            .sort((a, b) => stock(b) - stock(a))
            .map((id) => {
              const name = itemName(id);
              return {
                value: id,
                label: inventory ? t('cookingWorkbench.autoCookMaterialStock', { name, count: stock(id) }) : name,
              };
            }),
        ];
        return (
          <span key={slot} className="inline-flex items-center gap-1" data-autocook-slot={slot}>
            <span className="text-text-muted">{label}</span>
            <SelectDropdown
              value={entry.materials[slot] ?? ''}
              options={options}
              onChange={(value) => onSet(slot, value || null)}
              ariaLabel={t('cookingWorkbench.autoCookMaterial', { slot: label })}
              disabled={disabled}
              triggerClassName="mp-control-sm"
              minMenuWidth={200}
              maxMenuHeight={300}
              align="start"
            />
          </span>
        );
      })}
      {shortages.map((short) => (
        <span key={short.id} className="basis-full text-warning" data-autocook-short={short.id}>
          {t('cookingWorkbench.autoCookMaterialShort', { name: itemName(short.id), have: short.have, need: short.need })}
        </span>
      ))}
    </div>
  );
}

/** 清单里的菜：份数、轮数、库存估算、每格食材、先解锁、上下移、删除 */
export function AutoCookPlanList({
  entries,
  statusById,
  inventory,
  limits,
  onChange,
  emptyText,
  showStockUnknown = true,
  disabled = false,
}: {
  entries: readonly AutoCookPlanEntry[];
  statusById: Map<string, RecipeStatusInfo>;
  inventory: CuisineInventory | null;
  limits: StockLimits;
  onChange: (entries: AutoCookPlanEntry[]) => void;
  emptyText: string;
  /** 估算不出份数时（没有库存记录或没有槽位资料）显示「没有库存记录」；false 时什么都不显示 */
  showStockUnknown?: boolean;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  // The estimate only changes with the dishes, their chosen ingredients, the ranges and the record;
  // the option editor parses its value again on every render, so go by what they hold.
  const dishesKey = entries.map((entry) => `${entry.recipe}:${entry.materials.join(',')}`).join('|');
  const limitsKey = JSON.stringify([limits.maxQuality ?? null, limits.maxStars ?? null, limits.reserve ?? {}]);
  const servingsByRecipe = useMemo(() => {
    const servings = new Map<string, number | null>();
    for (const entry of entries) {
      const recipe = recipeById.get(entry.recipe);
      if (recipe) servings.set(entry.recipe, estimateServings(recipe, inventory, limits, entry.materials));
    }
    return servings;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by content, see above
  }, [dishesKey, limitsKey, inventory]);
  if (entries.length === 0) {
    return <p className="py-8 text-center text-xs text-text-secondary">{emptyText}</p>;
  }
  return (
    <ol className="space-y-1.5">
      {entries.map((entry, index) => {
        const recipe = recipeById.get(entry.recipe);
        if (!recipe) return null;
        const info = statusById.get(recipe.id);
        const servings = servingsByRecipe.get(entry.recipe) ?? null;
        const rounds = roundsFor(entry.portions);
        const short = servings !== null && (servings === 0 || (entry.portions > 0 && servings < entry.portions));
        const unlock = entry.target === 'unlock';
        // A dish of four slots cannot be unlocked in free cooking: offer the switch only to turn it off.
        const showUnlock = unlock || (unlockable(recipe) && (needsUnlock(info) || info?.status !== 'unlocked'));
        return (
          <li
            key={entry.recipe}
            className="mp-surface flex flex-wrap items-center gap-x-3 gap-y-1.5 px-2.5 py-2"
            data-autocook-entry={entry.recipe}
          >
            <span className="w-5 shrink-0 text-center text-xs tabular-nums text-text-muted">{index + 1}</span>
            <HandbookItemIcon name={recipe.name} size={30} />
            <div className="min-w-[140px] flex-1">
              <div className="truncate text-body font-semibold text-text-primary">{getRecipeName(recipe)}</div>
              <div className="truncate text-caption text-text-secondary">
                {getCategoryLabel(recipe.category)} · <StatusText info={info} />
              </div>
            </div>
            {showUnlock && (
              <UnlockToggle
                on={unlock}
                disabled={disabled}
                onToggle={() => onChange(setPlanTarget(entries, entry.recipe, unlock ? 'cook' : 'unlock'))}
              />
            )}
            {(servings !== null || showStockUnknown) && (
              <div className={clsx('shrink-0 text-caption tabular-nums', short ? 'text-warning' : 'text-text-secondary')}>
                {servings === null
                  ? t('cookingWorkbench.autoCookStockUnknown')
                  : t('cookingWorkbench.autoCookStock', { count: servings })}
              </div>
            )}
            <label
              className="inline-flex min-w-[170px] shrink-0 items-center gap-1 text-caption text-text-secondary"
              data-mp-tooltip={t(unlock ? 'cookingWorkbench.autoCookPortionsUnlockHint' : 'cookingWorkbench.autoCookPortionsHint')}
            >
              <input
                type="number"
                min={0}
                max={AUTO_COOK_MAX_PORTIONS}
                value={entry.portions}
                disabled={disabled}
                onChange={(event) => onChange(setPlanPortions(entries, entry.recipe, Number(event.target.value)))}
                className="mp-input mp-control-xs w-16 text-right tabular-nums"
                aria-label={t('cookingWorkbench.autoCookPortions')}
                data-autocook-portions={entry.recipe}
              />
              <span className="whitespace-nowrap">
                {unlock
                  ? rounds !== null
                    ? t('cookingWorkbench.autoCookPortionsAfterUnlock', { rounds })
                    : t('cookingWorkbench.autoCookPortionsUnlockOnly')
                  : rounds !== null
                    ? t('cookingWorkbench.autoCookPortionsUnit', { rounds })
                    : t('cookingWorkbench.autoCookPortionsAll')}
              </span>
            </label>
            <div className="flex shrink-0 items-center gap-0.5">
              <button type="button" onClick={() => onChange(movePlanEntry(entries, entry.recipe, -1))} disabled={disabled || index === 0}
                className="rounded-xs p-1 text-text-muted hover:bg-bg-hover hover:text-text-primary disabled:opacity-30" aria-label={t('cookingWorkbench.autoCookMoveUp')}
                data-autocook-up={entry.recipe}>
                <ArrowUp className="h-3.5 w-3.5" />
              </button>
              <button type="button" onClick={() => onChange(movePlanEntry(entries, entry.recipe, 1))} disabled={disabled || index === entries.length - 1}
                className="rounded-xs p-1 text-text-muted hover:bg-bg-hover hover:text-text-primary disabled:opacity-30" aria-label={t('cookingWorkbench.autoCookMoveDown')}
                data-autocook-down={entry.recipe}>
                <ArrowDown className="h-3.5 w-3.5" />
              </button>
              <button type="button" onClick={() => onChange(removePlanEntry(entries, entry.recipe))} disabled={disabled}
                className="rounded-xs p-1 text-text-muted hover:bg-bg-hover hover:text-error disabled:opacity-30" aria-label={t('cookingWorkbench.autoCookRemove')}
                data-autocook-remove={entry.recipe}>
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
            <SlotMaterials
              recipe={recipe}
              entry={entry}
              inventory={inventory}
              limits={limits}
              disabled={disabled}
              onSet={(slot, material) => onChange(setPlanMaterial(entries, entry.recipe, slot, material))}
            />
          </li>
        );
      })}
    </ol>
  );
}

/**
 * 每种食材的保留数量：做完后至少留下几个，所有星级合计。
 * 可加的食材是清单里各道菜槽位能放的，指定了的排前面。没有可加的也没有已加的时，
 * 显示 emptyText（不给就什么都不显示）。
 */
export function AutoCookReserveList({
  entries,
  reserve,
  inventory,
  onChange,
  label,
  emptyText,
  disabled = false,
}: {
  entries: readonly AutoCookPlanEntry[];
  reserve: Readonly<Record<string, number>>;
  inventory: CuisineInventory | null;
  onChange: (reserve: Record<string, number>) => void;
  /** 行首的标题；不给时不显示（任务选项里由选项名充当） */
  label?: ReactNode;
  emptyText?: string;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const itemName = useItemName();
  const candidates = useMemo(() => {
    const chosen = new Set(entries.flatMap((entry) => entry.materials.filter((id): id is string => !!id)));
    const accepted = new Set<string>();
    for (const entry of entries) {
      const recipe = recipeById.get(entry.recipe);
      if (recipe) for (const slot of slotCandidates(recipe)) for (const id of slot) accepted.add(id);
    }
    return [...accepted]
      .filter((id) => cookingItems[id] && !(id in reserve))
      .sort((a, b) => Number(chosen.has(b)) - Number(chosen.has(a)) || totalStock(inventory, b) - totalStock(inventory, a));
  }, [entries, reserve, inventory]);
  const reserved = Object.keys(reserve);
  if (!reserved.length && !candidates.length) {
    return emptyText ? <p className="text-xs text-text-secondary" data-autocook-reserve="empty">{emptyText}</p> : null;
  }
  const options = candidates.map((id) => {
    const name = itemName(id);
    return { value: id, label: inventory ? t('cookingWorkbench.autoCookReserveOption', { name, count: totalStock(inventory, id) }) : name };
  });
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-xs text-text-secondary" data-autocook-reserve>
      {label}
      {reserved.map((id) => {
        const name = itemName(id);
        return (
          <span
            key={id}
            className="inline-flex items-center gap-1 rounded-md border border-border bg-bg-elevated py-0.5 pl-2 pr-1"
            data-autocook-reserve-item={id}
          >
            <span className="text-text-primary">{name}</span>
            <input
              type="number"
              min={0}
              max={AUTO_COOK_MAX_RESERVE}
              value={reserve[id]}
              disabled={disabled}
              onChange={(event) => onChange(setReserveCount(reserve, id, Number(event.target.value)))}
              className="mp-input mp-control-xs w-14 text-right tabular-nums"
              aria-label={t('cookingWorkbench.autoCookReserveCount', { name })}
            />
            {inventory && (
              <span className="text-caption tabular-nums text-text-muted">
                {t('cookingWorkbench.autoCookReserveOf', { count: totalStock(inventory, id) })}
              </span>
            )}
            <button
              type="button"
              onClick={() => onChange(setReserveCount(reserve, id, null))}
              disabled={disabled}
              className="rounded-xs p-0.5 text-text-muted hover:bg-bg-hover hover:text-error disabled:opacity-30"
              aria-label={t('cookingWorkbench.autoCookReserveRemove', { name })}
              data-autocook-reserve-remove={id}
            >
              <X className="h-3 w-3" />
            </button>
          </span>
        );
      })}
      {candidates.length > 0 && (
        <SelectDropdown
          value=""
          options={options}
          onChange={(id) => {
            if (id) onChange(setReserveCount(reserve, id, 1));
          }}
          placeholder={t('cookingWorkbench.autoCookReserveAdd')}
          ariaLabel={t('cookingWorkbench.autoCookReserveAdd')}
          disabled={disabled}
          triggerClassName="mp-control-sm"
          minMenuWidth={200}
          maxMenuHeight={300}
          align="start"
        />
      )}
    </div>
  );
}
