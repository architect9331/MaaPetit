import clsx from 'clsx';
import { useTranslation } from 'react-i18next';
import { RotateCcw } from 'lucide-react';
import { NeighborGiftFilterRow } from '@/components/items/NeighborGiftFilterRow';
import { HandbookFilterRow, HandbookFilterToggle, HandbookLayoutToggle } from '@/components/ui/HandbookUI';
import { MultiChipGroup } from '@/components/ui/MultiChipGroup';
import { SearchInput } from '@/components/ui/SearchInput';
import { SortControl } from '@/components/ui/SortControl';
import { StatusFilterRow } from './CookingRecipeStatus';
import { countMatching, unlockLevelKey, type ProficiencyFilter, type RecipeFilters, type UnlockLevelKey } from '@/records/recipeFilters';
import { isFiltered, panelFilterCount, type RecipeFilterState } from './useRecipeFilters';
import { cookingGiftCounts } from '@/catalog/cookingNeighborGifts';
import {
  BUFF_FAMILIES,
  COOKING_APPLIANCES,
  RECIPES,
  DISH_CATEGORIES,
  DISH_QUALITIES,
  getApplianceLabel,
  getBuffFamilyLabel,
  getBuffFamilySummary,
  getCategoryHint,
  getCategoryLabel,
  getQualityLabel,
} from '@/catalog/recipes';
import { PROFICIENCY_LEVELS, type RecipeStatuses, type UnlockStatus } from '@/records/recipeStatus';

const UNLOCK_CHIPS: readonly UnlockStatus[] = ['locked', 'unlocked', 'unknown'];
const PROFICIENCY_CHIPS: readonly ProficiencyFilter[] = [...PROFICIENCY_LEVELS, 'none'];
const LEVEL_CHIPS: readonly UnlockLevelKey[] = [
  ...[...new Set(RECIPES.map(unlockLevelKey))].filter((key) => key !== 'other').sort((a, b) => a - b),
  'other',
];

function ChipText({ label, count }: { label: string; count?: number }) {
  if (count === undefined) return label;
  return (
    <>
      <span>{label}</span>
      <span className="opacity-75 tabular-nums">{count}</span>
    </>
  );
}

function ToggleChip({ on, onChange, label, count, hint, name }: {
  on: boolean;
  onChange: (on: boolean) => void;
  label: string;
  count?: number;
  hint: string;
  name?: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={() => onChange(!on)}
      className={clsx('mp-dex-chip', on && 'active')}
      data-mp-tooltip={hint}
      data-cooking-toggle={name}
    >
      <ChipText label={label} count={count} />
    </button>
  );
}

/** Chips of which one is always on */
function ChoiceChips<T extends string>({ value, options, onChange }: {
  value: T;
  options: readonly { id: T; label: string; count?: number; hint?: string }[];
  onChange: (value: T) => void;
}) {
  return options.map(({ id, label, count, hint }) => (
    <button
      key={id}
      type="button"
      aria-pressed={value === id}
      onClick={() => onChange(id)}
      data-mp-tooltip={hint}
      className={clsx('mp-dex-chip sm', value === id && 'active')}
    >
      <ChipText label={label} count={count} />
    </button>
  ));
}

const groupTitle = 'font-semibold text-text-muted mr-1';

/** The card above the recipe list: search, order and category, and the other conditions behind 「筛选」 */
export function CookingRecipeFilters({ filterState, statuses }: { filterState: RecipeFilterState; statuses: RecipeStatuses }) {
  const { t } = useTranslation();
  const { filters, change, reset, panelOpen, setPanelOpen, layout, setLayout } = filterState;
  const count = (condition: Partial<RecipeFilters>) => countMatching(condition, statuses);
  return (
    <div className="mp-card p-3 space-y-2">
      <HandbookFilterRow className="gap-2">
        <SearchInput
          className="min-w-[160px] flex-1 max-w-[260px]"
          type="text"
          value={filters.query}
          onChange={(query) => change({ query })}
          placeholder={t('cookingWorkbench.searchPlaceholder')}
          clear={{ label: t('cookingWorkbench.clearSearch'), onClick: () => change({ query: '' }) }}
        />
        <SortControl
          ariaLabel={t('handbook.sortBy')}
          value={filters.sortBy}
          onChange={(sortBy) => change({ sortBy })}
          options={[
            { value: 'default', label: t('cookingWorkbench.sortDefault') },
            { value: 'stamina_desc', label: t('cookingWorkbench.sortStamina') },
            { value: 'efficiency_desc', label: t('cookingWorkbench.sortEfficiency') },
            { value: 'profit_desc', label: t('cookingWorkbench.sortProfit') },
          ]}
        />

        <span className="ml-auto">
          <HandbookFilterToggle
            open={panelOpen}
            count={panelFilterCount(filters)}
            onToggle={() => setPanelOpen((open) => !open)}
            data-cooking-filters-toggle
          />
        </span>
        {isFiltered(filters) && (
          <button type="button" onClick={() => reset()} className="mp-btn mp-btn-sm mp-btn-ghost">
            <RotateCcw className="h-3.5 w-3.5" />
            <span>{t('cookingWorkbench.reset')}</span>
          </button>
        )}

        <HandbookLayoutToggle value={layout} onChange={setLayout} />
      </HandbookFilterRow>
      <HandbookFilterRow className="border-t border-border pt-2 text-xs">
        <span className="font-semibold text-text-secondary mr-1">{t('cookingWorkbench.category')}</span>
        <ChoiceChips
          value={filters.category}
          onChange={(category) => change({ category })}
          options={[
            { id: 'all', label: t('cookingWorkbench.all'), count: count({}) },
            ...DISH_CATEGORIES.map(({ id }) => ({
              id, label: getCategoryLabel(id), count: count({ category: id }), hint: getCategoryHint(id),
            })),
          ]}
        />
      </HandbookFilterRow>
      {panelOpen && <FilterPanel filterState={filterState} statuses={statuses} />}
    </div>
  );
}

function FilterPanel({ filterState: { filters, change }, statuses }: { filterState: RecipeFilterState; statuses: RecipeStatuses }) {
  const { t } = useTranslation();
  const count = (condition: Partial<RecipeFilters>) => countMatching(condition, statuses);
  /** 看料理记录的条件：还没读到时没有数字 */
  const countRecorded = (condition: Partial<RecipeFilters>) => (statuses.owned ? count(condition) : undefined);
  const all = { id: 'all', label: t('cookingWorkbench.all') } as const;
  const { buffFamily } = filters;
  return (
    <>
      <HandbookFilterRow className="border-t border-border pt-2">
        <ToggleChip
          on={filters.zeroRareOnly}
          onChange={(zeroRareOnly) => change({ zeroRareOnly })}
          label={t('cookingWorkbench.zeroRareOnly')}
          hint={t('cookingWorkbench.zeroRareTooltip')}
        />
        {statuses.inventory && (
          <ToggleChip
            name="cookable"
            on={filters.cookableOnly}
            onChange={(cookableOnly) => change({ cookableOnly })}
            label={t('cookingWorkbench.statusCookable')}
            count={count({ cookableOnly: true })}
            hint={t('cookingWorkbench.statusCookableTooltip')}
          />
        )}
        <ToggleChip
          name="uncollected"
          on={filters.uncollectedOnly}
          onChange={(uncollectedOnly) => change({ uncollectedOnly })}
          label={t('cookingWorkbench.statusUncollected')}
          count={countRecorded({ uncollectedOnly: true })}
          hint={t('cookingWorkbench.statusUncollectedTooltip')}
        />
        <ToggleChip
          name="uncooked"
          on={filters.uncookedOnly}
          onChange={(uncookedOnly) => change({ uncookedOnly })}
          label={t('cookingWorkbench.statusUncooked')}
          count={countRecorded({ uncookedOnly: true })}
          hint={t(
            statuses.collected
              ? 'cookingWorkbench.statusUncookedFilterTooltip'
              : 'cookingWorkbench.statusUncookedFilterNoAlbumTooltip',
          )}
        />
        <ToggleChip
          name="explore"
          on={filters.exploreOnly}
          onChange={(exploreOnly) => change({ exploreOnly })}
          label={t('cookingWorkbench.exploreOnly')}
          count={countRecorded({ exploreOnly: true })}
          hint={t('cookingWorkbench.exploreOnlyTooltip')}
        />
      </HandbookFilterRow>

      <StatusFilterRow
        unlock={filters.unlock}
        proficiency={filters.proficiency}
        unlockOptions={UNLOCK_CHIPS.map((id) => ({ id, count: countRecorded({ unlock: [id] }) }))}
        proficiencyOptions={PROFICIENCY_CHIPS.map((id) => ({ id, count: countRecorded({ proficiency: [id] }) }))}
        onUnlockChange={(unlock) => change({ unlock })}
        onProficiencyChange={(proficiency) => change({ proficiency })}
      />

      {/* 厨具 + 品质（品质对应卡片图框底色：蓝 / 紫 / 金） */}
      <HandbookFilterRow className="gap-x-4 border-t border-border pt-2 text-xs">
        <div className="flex items-center gap-1">
          <span className={groupTitle}>{t('cookingWorkbench.appliance')}</span>
          <ChoiceChips
            value={filters.appliance}
            onChange={(appliance) => change({ appliance })}
            options={[all, ...COOKING_APPLIANCES.map(({ id }) => ({ id, label: getApplianceLabel(id) }))]}
          />
        </div>
        <div className="flex items-center gap-1">
          <span className={groupTitle}>{t('cookingWorkbench.quality')}</span>
          <ChoiceChips
            value={filters.quality}
            onChange={(quality) => change({ quality })}
            options={[all, ...DISH_QUALITIES.map(({ id }) => ({ id, label: getQualityLabel(id) }))]}
          />
        </div>
      </HandbookFilterRow>

      {/* 解锁等级（多选）：按烹饪能力等级解锁的菜，其余归入「其他途径」 */}
      <HandbookFilterRow className="border-t border-border pt-2 text-xs">
        <MultiChipGroup
          title={t('cookingWorkbench.levelFilter')}
          allLabel={t('cookingWorkbench.all')}
          options={LEVEL_CHIPS.map((id) => ({ id, count: count({ levels: [id] }) }))}
          selected={filters.levels}
          label={(id) => (id === 'other' ? t('cookingWorkbench.levelOther') : `Lv.${id}`)}
          onChange={(levels) => change({ levels })}
        />
      </HandbookFilterRow>

      {/* 友邻（单选）+ 送礼反应（多选）：看某位友邻最喜爱、喜欢或不喜欢哪些菜 */}
      <HandbookFilterRow className="border-t border-border pt-2 text-xs">
        <NeighborGiftFilterRow value={filters.neighborGift} counts={cookingGiftCounts()} onChange={(neighborGift) => change({ neighborGift })} />
      </HandbookFilterRow>

      <HandbookFilterRow className="border-t border-border pt-2 text-xs">
        <span className={groupTitle}>{t('cookingWorkbench.buff')}</span>
        <ChoiceChips
          value={buffFamily}
          onChange={(next) => change({ buffFamily: next })}
          options={[
            { id: 'all', label: t('cookingWorkbench.allBuffs') },
            ...BUFF_FAMILIES.map(({ id }) => ({ id, label: getBuffFamilyLabel(id), hint: getBuffFamilySummary(id) })),
          ]}
        />
      </HandbookFilterRow>
      {buffFamily !== 'all' && (
        <p className="rounded-md border border-accent/25 bg-[var(--mp-accent-soft)] px-3 py-1.5 text-xs text-text-secondary">
          <span className="font-semibold text-text-primary">
            {getBuffFamilyLabel(buffFamily)}:{' '}
          </span>
          {getBuffFamilySummary(buffFamily)}
        </p>
      )}
    </>
  );
}
