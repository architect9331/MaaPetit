import { useTranslation } from 'react-i18next';
import { Flame, Square } from 'lucide-react';
import { SelectDropdown } from './ui/SelectDropdown';
import { AutoCookAddRecipe, AutoCookPlanList, AutoCookReserveList } from './CookingAutoCookPlanEditor';
import type { CuisineInventory } from '@/services/cuisineRecordService';
import { cuisineScanAvailable, startAutoCook, stopCuisineScan, useCuisineScan } from '@/services/cuisineScanService';
import { useAutoCookPlanStore } from '@/stores/cookingAutoCookPlanStore';
import {
  AUTO_COOK_QUALITIES,
  AUTO_COOK_STARS,
  autoCookParams,
  type StockLimits,
} from '@/utils/cookingAutoCookPlan';
import type { RecipeStatusInfo } from '@/utils/cuisineRecipeStatus';

function RunButton() {
  const { t } = useTranslation();
  const plan = useAutoCookPlanStore((state) => state.plan);
  const kind = useCuisineScan((state) => state.kind);
  const message = useCuisineScan((state) => (state.messageKind === 'autoCook' ? state.message : ''));
  const available = cuisineScanAvailable();
  const note = !available ? t('cookingWorkbench.autoCookDesktopOnly') : message;
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      {note && <span className="text-caption text-text-muted" role="status">{note}</span>}
      {kind === 'autoCook' ? (
        <button
          type="button"
          onClick={stopCuisineScan}
          className="mp-btn mp-btn-sm mp-btn-danger shrink-0"
          data-autocook-run="running"
        >
          <Square className="h-3.5 w-3.5 shrink-0" />
          {t('cookingWorkbench.autoCookStop')}
        </button>
      ) : (
        <button
          type="button"
          onClick={() => void startAutoCook(autoCookParams(plan))}
          disabled={!available || kind !== null || plan.entries.length === 0}
          data-mp-tooltip={t('cookingWorkbench.autoCookStartHint')}
          className="mp-btn mp-btn-sm mp-btn-primary shrink-0"
          data-autocook-run
        >
          <Flame className="h-3.5 w-3.5 shrink-0" />
          {t('cookingWorkbench.autoCookStart')}
        </button>
      )}
    </span>
  );
}

/** 工作台「自动做菜」页签：排好要做的菜、份数和食材，从这里发起时只用这里的方案 */
export function CookingAutoCookPanel({
  statusById,
  inventory,
}: {
  statusById: Map<string, RecipeStatusInfo>;
  inventory: CuisineInventory | null;
}) {
  const { t } = useTranslation();
  const plan = useAutoCookPlanStore((state) => state.plan);
  const { setEntries, setReserveAll, setQuality, setStars, setStopWhenFull, clear } = useAutoCookPlanStore.getState();
  const qualityOptions = AUTO_COOK_QUALITIES.map((quality) => ({
    value: quality,
    label: t(`cookingWorkbench.autoCookQuality_${quality}`),
  }));
  const starOptions = AUTO_COOK_STARS.map((stars) => ({
    value: String(stars),
    label: t(`cookingWorkbench.autoCookStars_${stars}`),
  }));
  const limits: StockLimits = { maxQuality: plan.maxQuality, maxStars: plan.maxStars, reserve: plan.reserve };

  return (
    <section className="shrink-0 space-y-3" data-cooking-autocook>
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="text-sm font-bold text-text-primary">
          {t('cookingWorkbench.autoCookTitle', { count: plan.entries.length })}
        </h3>
        <AutoCookAddRecipe entries={plan.entries} statusById={statusById} onChange={setEntries} />
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <RunButton />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-text-secondary">
        <label className="inline-flex items-center gap-2">
          {t('cookingWorkbench.autoCookQuality')}
          <SelectDropdown
            value={plan.maxQuality}
            options={qualityOptions}
            onChange={(value) => setQuality(value as typeof plan.maxQuality)}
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
            onChange={(value) => setStars(Number(value) as typeof plan.maxStars)}
            ariaLabel={t('cookingWorkbench.autoCookStars')}
            minMenuWidth={150}
            triggerClassName="mp-control-sm"
          />
        </label>
        <label className="inline-flex cursor-pointer items-center gap-1.5" data-mp-tooltip={t('cookingWorkbench.autoCookStopWhenFullHint')}>
          <input type="checkbox" checked={plan.stopWhenFull} onChange={(event) => setStopWhenFull(event.target.checked)} />
          {t('cookingWorkbench.autoCookStopWhenFull')}
        </label>
        {plan.entries.length > 0 && (
          <button type="button" onClick={clear} className="mp-btn mp-btn-sm mp-btn-ghost mp-btn-destructive ml-auto">
            {t('cookingWorkbench.autoCookClear')}
          </button>
        )}
      </div>
      <AutoCookReserveList
        entries={plan.entries}
        reserve={plan.reserve}
        inventory={inventory}
        limits={limits}
        onChange={setReserveAll}
        label={
          <span className="cursor-help" data-mp-tooltip={t('cookingWorkbench.autoCookReserveHint')}>
            {t('cookingWorkbench.autoCookReserve')}
          </span>
        }
      />

      <AutoCookPlanList
        entries={plan.entries}
        statusById={statusById}
        inventory={inventory}
        limits={limits}
        onChange={setEntries}
        emptyText={t('cookingWorkbench.autoCookEmpty')}
      />
      <p className="text-caption text-text-muted">{t('cookingWorkbench.autoCookNote')}</p>
    </section>
  );
}
