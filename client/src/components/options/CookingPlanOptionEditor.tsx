/**
 * 自动流里「自动做菜」的「菜谱清单」「单独保留」选项的编辑器（input_type
 * `cooking_plan`、`cooking_reserve`）。用工作台「自动做菜」页签的同一组组件，选项值是
 * 和页签交给智能体的参数同形状的 JSON 文本（见 records/cookingOption/cookingOption.ts）。
 *
 * 能读到当前账号的料理记录和背包时显示菜谱状态、库存估算和每种食材还能用几个，读不到就不显示。
 * 这个模块带着菜谱和食材资料，由 specialControls 按需加载。
 */
import { useEffect, useMemo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { FieldControlProps } from './specialControls';
import { AutoCookAddRecipe, AutoCookPlanList, AutoCookReserveList } from '@/components/items/CookingAutoCookPlanEditor';
import { useCookingRecordStore } from '@/records/cooking/store';
import { loadBackpack, useBackpack, useIngredientStock, useNoStock } from '@/records/inventory/store';
import { useIngredientGroups } from '@/records/ingredientGroups/store';
import { planFromOption, planOptionValue, type EditEntries } from '@/records/cookingPlan';
import { reserveFromOption, reserveOptionValue } from '@/records/cookingPlan';
import { planSettingsOf } from '@/records/cookingPlan';
import type { StockLimits } from '@/records/cookingPlan';
import { cookingOptionKind } from '@/records/cookingOption';
import { RECIPES } from '@/catalog/recipes';
import { getRecipeStatus } from '@/records/recipeStatus';
import { wholeRecipeMarks } from '@/records/cooking';

const text = (value: unknown) => (typeof value === 'string' ? value : '');

/** 当前账号的料理记录和食材：没加载过就加载一次，失败时只是没有记录 */
function useKitchen() {
  const record = useCookingRecordStore((state) => state.record);
  const inventory = useIngredientStock();
  const noStock = useNoStock();
  useEffect(() => {
    const store = useCookingRecordStore.getState();
    if (!store.record) void store.load();
    if (!useBackpack.getState().record) void loadBackpack();
  }, []);
  return { record, inventory, noStock };
}

function Invalid({ label, error, disabled, onClear }: { label: ReactNode; error: string; disabled: boolean; onClear: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="min-w-0 space-y-2 text-sm" data-cooking-option="invalid">
      <div className="min-w-0">{label}</div>
      <p className="text-xs text-error">{error}</p>
      <button
        type="button"
        disabled={disabled}
        onClick={onClear}
        className="mp-btn mp-btn-sm"
      >
        {t('cookingPlanOption.clear')}
      </button>
    </div>
  );
}

export function CookingPlanOptionEditor({ field, label, value, error, disabled, onChange, params: taskParams }: FieldControlProps) {
  const { t } = useTranslation();
  const { record, inventory, noStock } = useKitchen();
  // Unknown without handbook data: an assorted dish is then not marked as skipped.
  const collected = useMemo(() => wholeRecipeMarks(record), [record]);
  const statusById = useMemo(
    () => new Map(RECIPES.map((recipe) => [recipe.id, getRecipeStatus(recipe, record, collected?.has(recipe.id))])),
    [record, collected],
  );
  const groups = useIngredientGroups();
  // The task's own settings, as the agent will get them: the reserve's "usable" and the estimates go by them.
  const params = taskParams();
  const settings = planSettingsOf(params);

  if (cookingOptionKind(field) === 'reserve') {
    const reserve = reserveFromOption(value);
    if (!reserve) return <Invalid label={label} error={error} disabled={disabled} onClear={() => onChange('{}')} />;
    return (
      <div className="min-w-0 space-y-2" data-cooking-option="reserve">
        <div className="min-w-0">{label}</div>
        <AutoCookReserveList
          entries={planFromOption(text(params.plan)) ?? []}
          reserve={reserve}
          inventory={inventory}
          noStock={noStock}
          limits={settings}
          onChange={(edit) => onChange(reserveOptionValue(edit(reserve)))}
          emptyText={t('cookingPlanOption.reserveEmpty')}
          disabled={disabled}
        />
      </div>
    );
  }

  const entries = planFromOption(value);
  if (!entries) return <Invalid label={label} error={error} disabled={disabled} onClear={() => onChange('[]')} />;
  const limits: StockLimits = { ...settings, groups };
  const commit = (edit: EditEntries) => onChange(planOptionValue(edit(entries)));
  return (
    <div className="min-w-0 space-y-2" data-cooking-option="plan">
      <div className="flex min-w-0 items-center justify-between gap-2">
        <div className="min-w-0">{label}</div>
        {entries.length > 0 && (
          <span className="shrink-0 text-xs tabular-nums text-text-secondary">
            {t('cookingPlanOption.summaryDishes', { count: entries.length })}
          </span>
        )}
      </div>
      <AutoCookAddRecipe entries={entries} statusById={statusById} collected={collected} onChange={commit} disabled={disabled} />
      <AutoCookPlanList
        entries={entries}
        statusById={statusById}
        collected={collected}
        inventory={inventory}
        limits={limits}
        onChange={commit}
        emptyText={t('cookingPlanOption.planEmpty')}
        disabled={disabled}
      />
      <p className="text-xs text-text-secondary">{t('cookingPlanOption.planHint')}</p>
    </div>
  );
}
