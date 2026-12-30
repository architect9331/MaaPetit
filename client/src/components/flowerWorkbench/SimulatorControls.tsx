import { memo, useEffect, useMemo, useState, type ComponentProps } from 'react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import {
  AlertTriangle, ArrowDown, ArrowRight, ArrowUp, Eraser, RotateCcw, Save, SlidersHorizontal, Wand2,
} from 'lucide-react';
import { Slider } from '@/components/ui/Slider';
import { MAX_FLOWER_STOCK, type FlowerInventory } from '@/utils/flowerBoard';
import {
  FLOWER_FAMILIES, flowerRoutes, trialRecipe, TRIAL_RECIPES,
  type FlowerFamilyId, type GardenEvaluation, type FlowerPlantCell, type SolveMultiRecipeResult,
} from '@/utils/flowerHybrid';
import { requirements, type Ledger } from '@/utils/flowerJournal';
import { getColorName, getFamilyName } from '@/utils/flowerLabels';
import { MAX_MAX_FLOWER_COUNT } from '@/utils/flowerPlan';
import { getFlowerDetails } from '@/utils/handbookFlowers';
import { FlowerBreedingChart } from '../FlowerBreedingChart';
import { ColorChip } from '../FlowerColorChip';
import { FlowerOptimizationSettings } from '../FlowerOptimization';
import { FlowerStock, RouteDetails, useFlowerCopy } from '../FlowerStock';
import { handbookSelected } from '../handbook/HandbookUI';
import { SelectDropdown } from '../ui/SelectDropdown';
import { MIN_MAX_FLOWER_COUNT, type FlowerPlanModel } from '@/features/flower/useFlowerPlan';

function QuantityNumberInput({
  value,
  min,
  max,
  onCommit,
  ariaLabel,
  className,
}: {
  value: number;
  min: number;
  max: number;
  onCommit: (next: number) => void;
  ariaLabel: string;
  className?: string;
}) {
  const [draft, setDraft] = useState(() => String(value));

  useEffect(() => {
    setDraft(String(value));
  }, [value]);

  const commit = (raw: string) => {
    const parsed = Number.parseInt(raw, 10);
    const next = Number.isFinite(parsed) ? Math.max(min, Math.min(max, parsed)) : value;
    setDraft(String(next));
    if (next !== value) {
      onCommit(next);
    }
  };

  return (
    <input
      type="number"
      min={min}
      max={max}
      step={1}
      value={draft}
      aria-label={ariaLabel}
      onChange={(e) => {
        const raw = e.target.value;
        setDraft(raw);
        const parsed = Number.parseInt(raw, 10);
        if (Number.isFinite(parsed) && parsed >= min && parsed <= max) {
          onCommit(parsed);
        }
      }}
      onBlur={() => commit(draft)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
      }}
      className={clsx(
        'w-14 rounded-md border border-border bg-bg-secondary px-1.5 py-0.5 text-right font-mono text-xs font-bold text-text-primary tabular-nums mp-field',
        className,
      )}
    />
  );
}

function qualityTone(quality: string) {
  if (quality === 'gold' || quality === 'purple') return quality;
  return quality === 'blue' ? 'accent' : 'neutral';
}

export interface StockControls {
  inventory: FlowerInventory;
  available: FlowerInventory;
  ledger: Ledger;
  ledgerFailed: boolean;
  pending: FlowerInventory | null;
  exceedsStockLimit: boolean;
  saveParentCounts: () => void;
  editStock: (notes: Ledger, stock: FlowerInventory) => void;
  editInventory: () => void;
}

interface ControlsProps {
  model: FlowerPlanModel['controls'];
  stock: StockControls;
  settings: ComponentProps<typeof FlowerOptimizationSettings>;
  bestSplitByColor: SolveMultiRecipeResult['bestSplitByColor'];
  evaluation: GardenEvaluation;
  isManualOverride: boolean;
  displayCells: (FlowerPlantCell | null)[];
  displayObstacles: boolean[];
}

export const SimulatorControls = memo(function SimulatorControls({
  model, stock, settings, bestSplitByColor, evaluation, isManualOverride, displayCells, displayObstacles,
}: ControlsProps) {
  const { t } = useTranslation();
  const l = useFlowerCopy();
  const {
    inventory, available, ledger, ledgerFailed, pending, exceedsStockLimit, saveParentCounts, editStock, editInventory,
  } = stock;
  const {
    plan, simTiers, activeRecipe, activeRecipes, trial, familySupportsMultiRecipe, isMultiRecipe,
    multiTopology, parentColors, priority, moveTarget, byproductRiskColors, isSelfCross,
    inputs, maxCountDraft, setMaxCountDraft, maxFlowerCount, setMaxFlowerCount, commitMaxFlowerCount,
    effectiveQuantityMode, missingRecipes, minTotalForAutoSplit, effTotalCount, setParentColorCount,
    chooseRecipe, selectFamily, handleToggleMultiRecipe, updatePlan, reSolve,
  } = model;
  const { simFamily, priorityMode, spaceMode, customTool, brushColor, objective, strictNoByproduct } = plan;
  const required = useMemo(() => requirements(displayCells, displayObstacles), [displayCells, displayObstacles]);

  return (
    <div className="lg:col-span-5 space-y-4">
      {/* 1. 目标配方选择 */}
      <div className="mp-surface p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Wand2 className="h-4 w-4 text-accent" />
            <h3 className="text-sm font-semibold text-text-primary">
              {t('flowerWorkbench.targetRecipeTitle')}
            </h3>
          </div>
          <SelectDropdown
            ariaLabel={t('flowerWorkbench.targetRecipeTitle')}
            value={simFamily}
            onChange={(val) => selectFamily(val as FlowerFamilyId)}
            align="end"
            minMenuWidth={140}
            className="min-w-[116px]"
            triggerClassName="!h-7 !rounded-lg !border-border !bg-bg-secondary !px-2.5 !py-0 !text-xs !font-semibold !text-text-primary"
            options={FLOWER_FAMILIES.map((f) => ({
              value: f.id,
              label: getFamilyName(f.id),
            }))}
          />
        </div>

        {!trial && familySupportsMultiRecipe && (
          <div className="flex flex-wrap items-center justify-between gap-2 text-caption">
            {isMultiRecipe ? (
              <>
                <span className="inline-flex items-center gap-1 rounded-lg bg-accent/12 px-2 py-0.5 font-semibold text-text-primary">
                  {multiTopology.kind === 'star'
                    ? t('flowerWorkbench.multiRecipeBadgeStar', {
                        colors: parentColors.length,
                      })
                    : t('flowerWorkbench.multiRecipeBadgeChain', {
                        colors: parentColors.length,
                      })}
                </span>
                <button
                  type="button"
                  onClick={() => chooseRecipe(activeRecipe)}
                  className="font-medium text-accent hover:underline"
                >
                  {t('flowerWorkbench.multiRecipeReset')}
                </button>
              </>
            ) : (
              <span className="text-text-secondary">
                {t('flowerWorkbench.multiRecipeHint')}
              </span>
            )}
          </div>
        )}

        {activeRecipes.map(recipe => <RouteDetails key={recipe.id} recipe={recipe} stock={available} />)}
        <FlowerStock family={simFamily} ledger={ledger} stock={inventory}
          required={required}
          edit={editStock} />
        {ledgerFailed && <p role="alert">{l('stock_notes_could_not_be_saved')}</p>}
        {TRIAL_RECIPES.some(r => r.family === simFamily) && <div className="flex flex-wrap gap-2">
          {flowerRoutes(simFamily).filter(r => TRIAL_RECIPES.some(c => c.family === r.family && c.result === r.result)).map(r =>
            <button type="button" key={r.id} className="mp-btn mp-btn-sm"
              aria-pressed={r.id === activeRecipe?.id} onClick={() => chooseRecipe(r, true)}>
              {getColorName(simFamily, r.parentA)} + {getColorName(simFamily, r.parentB)} → {getColorName(simFamily, r.result)}
              {!!trialRecipe(r.id) && ' · ' + t('flowerWorkbench.trialOnly')}
            </button>)}
        </div>}
        <FlowerBreedingChart
          family={simFamily}
          activeRecipes={activeRecipes}
          onSelectRecipe={chooseRecipe}
          onToggleMultiRecipe={trial ? undefined : handleToggleMultiRecipe}
        />

        {isMultiRecipe && (
          <section className="space-y-2 border-t border-border/70 pt-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="font-semibold text-text-primary">{t('flowerWorkbench.targetPriority')}</h4>
              <div className="inline-flex flex-wrap rounded-lg border border-border bg-bg-secondary p-0.5">
                {(['balanced', 'quality', 'custom'] as const).map(mode => (
                  <button
                    key={mode}
                    type="button"
                    aria-pressed={priorityMode === mode}
                    onClick={() => updatePlan({ priorityMode: mode })}
                    className={clsx(
                      'rounded-md px-2.5 py-1 font-semibold transition-colors',
                      priorityMode === mode ? handbookSelected : 'text-text-secondary hover:text-text-primary',
                    )}
                  >
                    {t(`flowerWorkbench.priority.${mode}`)}
                  </button>
                ))}
              </div>
            </div>
            <ol className="space-y-1">
              {priority.ordered.map((color, index) => {
                const quality = getFlowerDetails(simFamily, color)?.quality ?? 'common';
                const count = evaluation.outcomeCounts.find(o => o.isTarget && o.color === color)?.judgments ?? 0;
                return (
                  <li key={color} className="flex flex-wrap items-center gap-2 rounded-lg bg-bg-secondary/75 px-2 py-1">
                    {priorityMode === 'custom' && (
                      <span className="w-4 text-center font-mono font-semibold text-text-secondary">{index + 1}</span>
                    )}
                    <ColorChip family={simFamily} color={color} size="sm" />
                    <span className={clsx('mp-pill', qualityTone(quality))}>{t(`handbook.labels.${quality}`)}</span>
                    <span className="ml-auto font-medium tabular-nums text-text-primary">
                      {t('flowerWorkbench.judgmentsCount', { count })}
                    </span>
                    {priorityMode === 'custom' && (
                      <div className="flex gap-1">
                        {([-1, 1] as const).map(offset => {
                          const Icon = offset < 0 ? ArrowUp : ArrowDown;
                          const action = offset < 0 ? t('contextMenu.moveUp') : t('contextMenu.moveDown');
                          return (
                            <button
                              type="button"
                              key={offset}
                              data-mp-tooltip={action}
                              aria-label={`${action} ${getColorName(simFamily, color)}`}
                              disabled={index + offset < 0 || index + offset >= priority.ordered.length}
                              onClick={() => moveTarget(index, offset)}
                              className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-border bg-bg-primary text-text-primary enabled:hover:border-accent enabled:hover:text-accent disabled:opacity-30"
                            >
                              <Icon className="h-3.5 w-3.5" />
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </li>
                );
              })}
            </ol>
            <p className="text-caption leading-relaxed text-text-secondary">
              {isManualOverride ? t('flowerWorkbench.priority.manualHint')
                : t(`flowerWorkbench.priority.${priorityMode}Hint`)}
            </p>
          </section>
        )}
      </div>

      {/* 2. 数量与求解约束（滑块实时求解） */}
      {activeRecipe && (
        <div className="mp-surface p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <SlidersHorizontal className="h-4 w-4 text-accent" />
              <h3 className="text-sm font-semibold text-text-primary">
                {t('flowerWorkbench.quantityConstraintTitle')}
              </h3>
            </div>

            {effectiveQuantityMode !== 'unlimited' && (
              <label
                className="inline-flex items-center gap-1.5 text-xs text-text-secondary"
                data-mp-tooltip={t('flowerWorkbench.quantityLimitHint', {
                  min: MIN_MAX_FLOWER_COUNT,
                  max: MAX_MAX_FLOWER_COUNT,
                })}
              >
                <span className="font-medium">
                  {t('flowerWorkbench.quantityLimitLabel')}
                </span>
                <input
                  type="number"
                  min={MIN_MAX_FLOWER_COUNT}
                  max={MAX_MAX_FLOWER_COUNT}
                  step={1}
                  value={maxCountDraft}
                  onChange={(e) => {
                    const raw = e.target.value;
                    setMaxCountDraft(raw);
                    const parsed = Number.parseInt(raw, 10);
                    if (
                      Number.isFinite(parsed) &&
                      parsed >= MIN_MAX_FLOWER_COUNT &&
                      parsed <= MAX_MAX_FLOWER_COUNT
                    ) {
                      setMaxFlowerCount(parsed);
                    }
                  }}
                  onBlur={() => commitMaxFlowerCount(maxCountDraft)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      commitMaxFlowerCount(maxCountDraft);
                      e.currentTarget.blur();
                    }
                  }}
                  className="w-16 rounded-lg border border-border bg-bg-secondary px-2 py-0.5 text-right font-mono text-xs font-semibold text-text-primary tabular-nums mp-field"
                />
                {t('flowerWorkbench.unitPlantShort') && (
                  <span>{t('flowerWorkbench.unitPlantShort')}</span>
                )}
              </label>
            )}
          </div>

          {/* 数量约束模式切换 */}
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              aria-pressed={effectiveQuantityMode === 'fixed_pair'}
              onClick={() => reSolve({ quantityMode: 'fixed_pair' })}
              className={clsx(
                'rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors',
                effectiveQuantityMode === 'fixed_pair'
                  ? handbookSelected
                  : 'border-border bg-bg-secondary text-text-secondary hover:text-text-primary',
              )}
            >
              {t('flowerWorkbench.qtyModeFixedPair')}
            </button>

            {!isSelfCross && (
              <button
                type="button"
                onClick={() => reSolve({ quantityMode: 'auto_split' })}
                className={clsx(
                  'rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors',
                  effectiveQuantityMode === 'auto_split'
                    ? handbookSelected
                    : 'border-border bg-bg-secondary text-text-secondary hover:text-text-primary',
                )}
              >
                {t('flowerWorkbench.qtyModeAutoSplit')}
              </button>
            )}

            {spaceMode === 'custom' && (
              <button
                type="button"
                onClick={() => reSolve({ quantityMode: 'unlimited' })}
                className={clsx(
                  'rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors',
                  effectiveQuantityMode === 'unlimited'
                    ? handbookSelected
                    : 'border-border bg-bg-secondary text-text-secondary hover:text-text-primary',
                )}
              >
                {t('flowerWorkbench.qtyModeUnlimited')}
              </button>
            )}
          </div>

          {effectiveQuantityMode === 'fixed_pair' && inputs.cappedStock.size > 0 && (
            <p className="text-xs text-text-secondary" role="status">
              {t('flowerWorkbench.cappedStockHint', {
                stock: Array.from(inputs.cappedStock, ([color, n]) => `${getColorName(simFamily, color)} ×${n}`).join(' / '),
                limit: maxFlowerCount,
              })}
            </p>
          )}
          {missingRecipes.length > 0 && !isManualOverride && (
            <p className="text-xs text-text-secondary" role="status">
              {t('flowerWorkbench.missingParents', {
                targets: missingRecipes.map(r => getColorName(simFamily, r.result)).join(' / '),
              })}
            </p>
          )}
          {effectiveQuantityMode === 'unlimited' ? (
            <p className="px-3 py-2.5 text-xs text-text-secondary">
              {t('flowerWorkbench.unlimitedCustomHint')}
            </p>
          ) : effectiveQuantityMode === 'auto_split' && !isSelfCross ? (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-text-primary">
                    {t('flowerWorkbench.totalCountLabel')}
                  </span>
                  <div className="inline-flex items-center gap-1">
                    <QuantityNumberInput
                      value={effTotalCount}
                      min={minTotalForAutoSplit}
                      max={maxFlowerCount}
                      ariaLabel={t('flowerWorkbench.totalCountLabel')}
                      onCommit={(next) => reSolve({ totalCount: next })}
                    />
                    {t('flowerWorkbench.unitPlantShort') && (
                      <span className="font-medium text-text-secondary">
                        {t('flowerWorkbench.unitPlantShort')}
                      </span>
                    )}
                  </div>
                </div>
                <Slider
                  label={t('flowerWorkbench.totalCountLabel')}
                  min={minTotalForAutoSplit}
                  max={maxFlowerCount}
                  step={1}
                  value={effTotalCount}
                  onChange={next => reSolve({ totalCount: next })}
                  className="w-full"
                />
              </div>
              {bestSplitByColor && (
                <div className="rounded-xl border border-accent/35 bg-accent/10 px-3 py-2 text-xs font-semibold text-text-primary">
                  {parentColors.length === 2
                    ? t('flowerWorkbench.recommendedSplit', {
                        nameA: getColorName(activeRecipe.family, parentColors[0]),
                        countA: bestSplitByColor[parentColors[0]] ?? 0,
                        nameB: getColorName(activeRecipe.family, parentColors[1]),
                        countB: bestSplitByColor[parentColors[1]] ?? 0,
                      })
                    : t('flowerWorkbench.recommendedSplitMulti', {
                        items: parentColors
                          .map((c) => {
                            const count = bestSplitByColor[c] ?? 0;
                            const unit = t('flowerWorkbench.unitPlantShort');
                            return unit
                              ? `${getColorName(activeRecipe.family, c)} ${count} ${unit}`
                              : `${count} ${getColorName(activeRecipe.family, c)}`;
                          })
                          .join(' + '),
                      })}
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              {parentColors.map((color) => {
                const curVal = inputs.displayCounts[color] ?? 0;
                const label = t('flowerWorkbench.parentCountLabel', {
                  name: getColorName(activeRecipe.family, color),
                });
                const isHub = isMultiRecipe && multiTopology.hubColor === color;
                return (
                  <div key={color} className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="inline-flex items-center gap-1.5 font-semibold text-text-primary">
                        <ColorChip
                          family={activeRecipe.family}
                          color={color}
                          size="sm"
                        />
                        {label}
                        {isHub && (
                          <span className="rounded bg-accent/15 px-1.5 py-0.5 text-micro font-semibold text-accent">
                            {t('flowerWorkbench.hubParentTag')}
                          </span>
                        )}
                      </span>
                      <div className="inline-flex items-center gap-1">
                        <QuantityNumberInput
                          value={curVal}
                          min={0}
                          max={maxFlowerCount}
                          ariaLabel={label}
                          onCommit={(next) => setParentColorCount(color, next)}
                        />
                        {t('flowerWorkbench.unitPlantShort') && (
                          <span className="font-medium text-text-secondary">
                            {t('flowerWorkbench.unitPlantShort')}
                          </span>
                        )}
                      </div>
                    </div>
                    <Slider
                      min={0}
                      max={maxFlowerCount}
                      step={1}
                      value={curVal}
                      label={label}
                      onChange={next => setParentColorCount(color, next)}
                      className="w-full"
                    />
                  </div>
                );
              })}
              {exceedsStockLimit && (
                <p role="status" className="text-xs text-text-secondary">
                  {t('flowerWorkbench.stockLimitHint', { max: MAX_FLOWER_STOCK })}
                </p>
              )}
              <div className="flex flex-wrap items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={editInventory}
                  className="me-auto inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline"
                >
                  {t('flowerWorkbench.editInventory')}
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
                {/* 改过任何亲本的试算数量就能还原，包括只改了商店花（它不写回手头数量，pending 里没有） */}
                {Object.keys(inputs.editedCounts).length > 0 && (
                  <button
                    type="button"
                    onClick={() => reSolve({ colorCounts: {} })}
                    className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-medium text-text-secondary hover:bg-bg-hover hover:text-text-primary"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    {t('flowerWorkbench.restoreInventory')}
                  </button>
                )}
                <button
                  type="button"
                  onClick={saveParentCounts}
                  disabled={!pending}
                  className="mp-btn mp-btn-sm mp-btn-primary"
                >
                  <Save className="h-3.5 w-3.5" />
                  {t('flowerWorkbench.saveInventory')}
                </button>
              </div>
            </div>
          )}

          {/* 优化目标与严格防串色 */}
          <div className="space-y-2.5 pt-2 border-t border-border/60">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-medium text-text-secondary">
                {t('flowerWorkbench.objectiveLabel')}
              </span>
              <div className="inline-flex rounded-lg border border-border bg-bg-secondary p-0.5">
                <button
                  type="button"
                  onClick={() => reSolve({ objective: 'max_judgments' })}
                  className={clsx(
                    'rounded-md px-2.5 py-1 font-semibold transition-colors',
                    objective === 'max_judgments'
                      ? handbookSelected
                      : 'text-text-secondary hover:text-text-primary',
                  )}
                >
                  {t('flowerWorkbench.objectiveJudgments')}
                </button>
                <button
                  type="button"
                  onClick={() => reSolve({ objective: 'max_expected' })}
                  className={clsx(
                    'rounded-md px-2.5 py-1 font-semibold transition-colors',
                    objective === 'max_expected'
                      ? handbookSelected
                      : 'text-text-secondary hover:text-text-primary',
                  )}
                >
                  {t('flowerWorkbench.objectiveExpected')}
                </button>
              </div>
            </div>

            <FlowerOptimizationSettings {...settings} />

            {!isSelfCross && (
              <label className="flex items-center gap-2 text-xs font-medium text-text-primary cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={strictNoByproduct}
                  onChange={(e) => reSolve({ strictNoByproduct: e.target.checked })}
                  className="h-3.5 w-3.5 rounded"
                />
                <span>{t('flowerWorkbench.strictNoByproductLabel')}</span>
              </label>
            )}

            {byproductRiskColors.length > 0 && (
              <div className="flex items-start gap-2 rounded-xl border border-warning/35 bg-warning/10 p-2.5 text-xs text-text-primary leading-relaxed">
                <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0" />
                <span>
                  {t('flowerWorkbench.byproductRiskNotice', {
                    colors: byproductRiskColors
                      .map((c) => getColorName(activeRecipe.family, c))
                      .join(' / '),
                  })}
                </span>
              </div>
            )}
          </div>
        </div>
      )}

      {/* 3. 手动微调画笔（自由圈定地形模式下展示） */}
      {spaceMode === 'custom' && (
        <div className="mp-surface p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-text-primary">
              {t('flowerWorkbench.brushSectionTitle')}
            </h3>
            <span className="text-xs text-text-secondary">
              {getFamilyName(simFamily)}
            </span>
          </div>

          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => updatePlan({ customTool: 'plant', brushColor: null })}
              className={clsx(
                'inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-xs font-semibold transition-colors',
                customTool === 'plant' && brushColor === null
                  ? handbookSelected
                  : 'border-border bg-bg-secondary text-text-secondary hover:bg-bg-hover hover:text-text-primary',
              )}
            >
              <Eraser className="h-3.5 w-3.5" />
              {t('flowerWorkbench.eraser')}
            </button>
            {simTiers.map(({ color }) => (
              <button
                key={color}
                type="button"
                onClick={() => updatePlan({ customTool: 'plant', brushColor: color })}
                className={clsx(
                  'rounded-full border-2 p-0.5 transition-all',
                  customTool === 'plant' && brushColor === color
                    ? 'border-transparent bg-[var(--mp-selected-bg)] scale-110'
                    : 'border-transparent hover:border-border',
                )}
              >
                <ColorChip family={simFamily} color={color} size="sm" />
              </button>
            ))}
          </div>
        </div>
      )}

      {evaluation.blockedCount > 0 && (
        <div className="flex items-start gap-2 rounded-xl border border-error/35 bg-error/10 p-3 text-xs text-text-primary leading-relaxed">
          <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
          <span>
            {t('flowerWorkbench.blockedWarning', { count: evaluation.blockedCount })}
          </span>
        </div>
      )}
    </div>
  );
});
