import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Compass, Flame, Square } from 'lucide-react';
import { SelectDropdown } from '@/components/ui/SelectDropdown';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { ExploreFirstDialog } from '@/components/items/PlanButton';
import { IngredientGroupManager } from './IngredientGroupManager';
import { AutoCookAddRecipe, AutoCookPlanList, AutoCookReserveList } from '@/components/items/CookingAutoCookPlanEditor';
import type { Inventory } from '@/records/inventory';
import { startAutoCook } from '@/flows/autoCook';
import { cookingRunAvailable, stopCookingRun, useCookingRun } from '@/flows/cookingRun';
import { useAutoCookPlanStore, useExplorePlanStore } from '@/records/cookingPlan/store';
import { useIngredientGroups } from '@/records/ingredientGroups/store';
import { autoCookParams, stillToExplore, type AutoCookPlan, type EditEntries } from '@/records/cookingPlan';
import { EXPLORE_CATEGORIES, explorable as canExplore } from '@/records/cookingPlan';
import { AUTO_COOK_STARS } from '@/records/cookingPlan';
import { AUTO_COOK_QUALITIES } from '@/records/cookingPlan';
import type { StockLimits } from '@/records/cookingPlan';
import type { RecipeStatusInfo } from '@/records/recipeStatus';
import type { Recipe } from '@/catalog/recipes';
import { recipeById } from '@/catalog/handbookCooking';

type PanelMode = 'cook' | 'explore';

/** 两个页签发起的是同一个任务（自动做菜），运行中两边都显示「停止」 */
function RunButton({ plan, mode }: { plan: AutoCookPlan; mode: PanelMode }) {
  const { t } = useTranslation();
  const explore = mode === 'explore';
  const kind = useCookingRun((state) => state.kind);
  const messageKind = explore ? 'explore' : 'autoCook';
  const message = useCookingRun((state) => state.messageKind === messageKind ? state.message : '');
  const available = cookingRunAvailable();
  const exploring = useCookingRun((state) => state.messageKind === 'explore');
  const note = !available
    ? t(explore ? 'cookingWorkbench.exploreDesktopOnly' : 'cookingWorkbench.autoCookDesktopOnly')
    : message;
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      {note && <span className="text-caption text-text-muted" role="status">{note}</span>}
      {kind === 'autoCook' ? (
        <button
          type="button"
          onClick={stopCookingRun}
          className="mp-btn mp-btn-sm mp-btn-danger shrink-0"
          data-autocook-run="running"
        >
          <Square className="h-3.5 w-3.5 shrink-0" />
          {t(exploring ? 'cookingWorkbench.exploreStop' : 'cookingWorkbench.autoCookStop')}
        </button>
      ) : (
        <button
          type="button"
          onClick={() => void startAutoCook(autoCookParams(plan, explore))}
          disabled={!available || kind !== null || !plan.entries.some((entry) => explore || entry.portions !== 0)}
          data-mp-tooltip={t(explore ? 'cookingWorkbench.exploreStartHint' : 'cookingWorkbench.autoCookStartHint')}
          className="mp-btn mp-btn-sm mp-btn-primary shrink-0"
          data-autocook-run
        >
          {explore ? <Compass className="h-3.5 w-3.5 shrink-0" /> : <Flame className="h-3.5 w-3.5 shrink-0" />}
          {t(explore ? 'cookingWorkbench.exploreStart' : 'cookingWorkbench.autoCookStart')}
        </button>
      )}
    </span>
  );
}

/**
 * 工作台「自动做菜」页签：排好要做的菜、份数和食材，从这里发起时只用这里的方案。
 * ``mode="explore"`` 是「自动探索」页签：只列还没学会的菜，每道只探索，方案另存一份。
 */
export function CookingAutoCookPanel({
  statusById,
  inventory,
  noStock,
  mode = 'cook',
  collected,
}: {
  statusById: ReadonlyMap<string, RecipeStatusInfo>;
  inventory: Inventory | null;
  /** 还没有库存记录（`useNoStock`）；`inventory` 是 null 也可能是读不出来 */
  noStock: boolean;
  mode?: PanelMode;
  /**
   * 图鉴已收集的菜：自由烹饪专属的菜只在没收集时能探索、自动做菜只做收集了的；null 是没同步过万象收藏，
   * 这些菜都不探索，自动做菜照常做
   */
  collected?: ReadonlySet<string> | null;
}) {
  const { t } = useTranslation();
  const explore = mode === 'explore';
  const store = explore ? useExplorePlanStore : useAutoCookPlanStore;
  // 自动做菜里没学会的菜：清单那一行直接转去自动探索；搜索加菜时先弹窗问
  const toExplore = explore ? undefined : (recipe: string) => useExplorePlanStore.getState().atLeast([{ recipe }]);
  const [asking, setAsking] = useState<string | null>(null);
  const [clearMode, setClearMode] = useState<PanelMode | null>(null);
  const plan = store((state) => state.plan);
  const running = useCookingRun((state) => state.kind !== null);
  const { editEntries, editReserve, change, clear } = store.getState();
  const explorable = useCallback(
    (recipe: Recipe) => canExplore(statusById.get(recipe.id), recipe, collected ? collected.has(recipe.id) : null),
    [statusById, collected],
  );
  // 探索清单里已经学会的菜自动移出（见 stillToExplore）；任务运行期间不改清单。
  useEffect(() => {
    if (!explore || running) return;
    const kept: EditEntries = (entries) => stillToExplore(entries, statusById, collected ?? undefined);
    if (kept(plan.entries).length < plan.entries.length) editEntries(kept);
  }, [explore, running, plan.entries, statusById, collected, editEntries]);
  const qualityOptions = AUTO_COOK_QUALITIES.map((quality) => ({
    value: quality,
    label: t(`cookingWorkbench.autoCookQuality_${quality}`),
  }));
  const starOptions = AUTO_COOK_STARS.map((stars) => ({
    value: String(stars),
    label: t(`cookingWorkbench.autoCookStars_${stars}`),
  }));
  const groups = useIngredientGroups();
  const { entries, ...settings } = plan;
  const limits: StockLimits = { ...settings, groups };

  return (
    <section className="shrink-0 space-y-3" data-cooking-autocook={explore ? 'explore' : ''}>
      <div className="flex flex-wrap items-center gap-3">
        <AutoCookAddRecipe
          entries={plan.entries}
          statusById={statusById}
          onChange={editEntries}
          only={explore ? explorable : undefined}
          categories={explore ? EXPLORE_CATEGORIES : undefined}
          onUnlearned={explore ? undefined : setAsking}
          collected={collected}
        />
        <ExploreFirstDialog
          recipe={asking ? recipeById.get(asking) ?? null : null}
          info={asking ? statusById.get(asking) : undefined}
          collected={asking && collected ? collected.has(asking) : null}
          onClose={() => setAsking(null)}
        />
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <RunButton plan={plan} mode={mode} />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-text-secondary">
        <label className="inline-flex items-center gap-2">
          {t('cookingWorkbench.autoCookQuality')}
          <SelectDropdown
            value={plan.maxQuality}
            options={qualityOptions}
            onChange={(value) => change({ maxQuality: value as typeof plan.maxQuality })}
            ariaLabel={t('cookingWorkbench.autoCookQuality')}
            minMenuWidth={150}
            triggerClassName="mp-control-sm"
          />
        </label>
        <label className="inline-flex items-center gap-2" data-mp-tooltip={t('cookingWorkbench.autoCookStarsHint')}>
          {t('cookingWorkbench.autoCookStars')}
          <SelectDropdown
            value={String(plan.maxStars)}
            options={starOptions}
            onChange={(value) => change({ maxStars: Number(value) as typeof plan.maxStars })}
            ariaLabel={t('cookingWorkbench.autoCookStars')}
            minMenuWidth={150}
            triggerClassName="mp-control-sm"
          />
        </label>
        <IngredientGroupManager />
        {plan.entries.length > 0 && (
          <button type="button" onClick={() => setClearMode(mode)} className="mp-btn mp-btn-sm mp-btn-ghost mp-btn-destructive ml-auto">
            {t('cookingWorkbench.autoCookClear')}
          </button>
        )}
      </div>
      <ConfirmDialog
        open={clearMode === mode && plan.entries.length > 0}
        title={t('cookingWorkbench.autoCookClear')}
        message={t(explore ? 'cookingWorkbench.exploreClearConfirm' : 'cookingWorkbench.autoCookClearConfirm', {
          count: plan.entries.length,
        })}
        cancelText={t('common.cancel')}
        confirmText={t('cookingWorkbench.autoCookClear')}
        destructive
        confirmOnEnter={false}
        onConfirm={() => { setClearMode(null); clear(); }}
        onCancel={() => setClearMode(null)}
        layerClassName="z-[170]"
      />
      <AutoCookReserveList
        entries={plan.entries}
        reserve={plan.reserve}
        inventory={inventory}
        noStock={noStock}
        limits={limits}
        onChange={editReserve}
        label={t('cookingWorkbench.autoCookReserve')}
      />
      {!explore && (
        <div className="text-xs text-text-secondary">
          <label className="inline-flex cursor-pointer items-center gap-1.5" data-mp-tooltip={t('cookingWorkbench.autoCookStopWhenFullHint')}>
            <input type="checkbox" checked={plan.stopWhenFull} onChange={(event) => change({ stopWhenFull: event.target.checked })} />
            {t('cookingWorkbench.autoCookStopWhenFull')}
          </label>
        </div>
      )}

      <AutoCookPlanList
        entries={plan.entries}
        statusById={statusById}
        inventory={inventory}
        noStock={noStock}
        limits={limits}
        onChange={editEntries}
        emptyText={t(explore ? 'cookingWorkbench.exploreEmpty' : 'cookingWorkbench.autoCookEmpty')}
        explore={explore}
        onExplore={toExplore}
        collected={collected}
      />
      {explore && <p className="text-caption text-text-muted">{t('cookingWorkbench.exploreNote')}</p>}
    </section>
  );
}
