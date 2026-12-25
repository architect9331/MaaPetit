import { memo, useDeferredValue, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { BarChart3, Info } from 'lucide-react';
import clsx from 'clsx';
import { ColorChip } from '../FlowerColorChip';
import { FlowerInsights } from '../FlowerInsights';
import { handbookSelected } from '@/components/items/HandbookUI';
import { Slider } from '../ui/Slider';
import type { FlowerInventory } from '@/utils/flowerBoard';
import {
  estimateYieldDistribution, flowerKey, getWaterBonusPct, trialRecipe,
  type FlowerColorId, type FlowerRecipe, type GardenEvaluation, type SolveMultiRecipeResult,
} from '@/utils/flowerHybrid';
import type { GardenSnapshot } from '@/utils/flowerJournal';
import type { FlowerPlan } from '@/utils/flowerPlan';

type YieldSettings = Pick<FlowerPlan, 'baseRatePct' | 'guestWaterCount' | 'npcWaterCount'>;

interface YieldPanelProps extends YieldSettings,
  Pick<SolveMultiRecipeResult, 'rows' | 'cols' | 'cells' | 'obstacles' | 'boundaryMode'> {
  evaluation: GardenEvaluation;
  activeRecipe: FlowerRecipe | undefined;
  targetColors: readonly FlowerColorId[];
  available: FlowerInventory;
  computing: boolean;
  updatePlan: (changes: Partial<YieldSettings>) => void;
  restore: (garden: GardenSnapshot) => boolean;
}

export const YieldPanel = memo(function YieldPanel({
  rows, cols, cells, obstacles, boundaryMode, evaluation, activeRecipe, targetColors,
  baseRatePct, guestWaterCount, npcWaterCount, available, computing, updatePlan, restore,
}: YieldPanelProps) {
  const { t } = useTranslation();
  const yieldInput = useMemo(() => ({
    rows, cols, cells, obstacles, boundaryMode,
    trialRoute: trialRecipe(activeRecipe?.id)?.id,
    targetFamily: activeRecipe?.family,
    targetColors,
    baseRate: baseRatePct / 100,
    guestWaterCount,
    npcWaterCount,
  }), [rows, cols, cells, obstacles, boundaryMode, activeRecipe, targetColors,
    baseRatePct, guestWaterCount, npcWaterCount]);
  // 记录和恢复必须使用同一版阵型与产量，等待计算时禁用整组操作。
  const deferredYieldInput = useDeferredValue(yieldInput);
  const yieldEstimate = useMemo(() => {
    const { rows, cols, cells, ...options } = deferredYieldInput;
    return estimateYieldDistribution(rows, cols, cells, options);
  }, [deferredYieldInput]);

  return (
    <>
      {/* 4 联核心统计 */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="mp-surface px-3.5 py-3">
          <p className="text-xs font-medium text-text-secondary">
            {t('flowerWorkbench.targetJudgments')}
          </p>
          <p className="mt-1 text-2xl font-bold text-text-primary tabular-nums">
            {evaluation.targetJudgments}
          </p>
        </div>
        <div className="mp-surface px-3.5 py-3">
          <p className="text-xs font-medium text-text-secondary">
            {t('flowerWorkbench.byproductJudgments')}
          </p>
          <p
            className={clsx(
              'mt-1 w-fit rounded px-1 text-2xl font-bold tabular-nums text-text-primary',
              evaluation.byproductJudgments > 0 ? 'bg-warning/15' : 'bg-success/15',
            )}
          >
            {evaluation.byproductJudgments}
          </p>
        </div>
        <div className="mp-surface px-3.5 py-3">
          <p className="text-xs font-medium text-text-secondary">
            {t('flowerWorkbench.plantedAndSlots')}
          </p>
          <p className="mt-1 text-2xl font-bold text-text-primary tabular-nums">
            {evaluation.plantedCount}{' '}
            <span className="text-sm font-medium text-text-secondary">
              / {evaluation.activeSpawnSlots}
            </span>
          </p>
        </div>
        <div className="mp-surface px-3.5 py-3">
          <p className="text-xs font-medium text-text-secondary">
            {t('flowerWorkbench.blockedCount')}
          </p>
          <p
            className={clsx(
              'mt-1 w-fit rounded px-1 text-2xl font-bold tabular-nums text-text-primary',
              evaluation.blockedCount > 0 ? 'bg-error/15' : 'bg-success/15',
            )}
          >
            {evaluation.blockedCount}
          </p>
        </div>
      </div>

      {/* 次日产出期望与概率分布估算卡片 */}
      <div className="mp-surface p-4 space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <BarChart3 className="h-4.5 w-4.5 text-accent" />
            <h3 className="text-sm font-semibold text-text-primary">
              {t('flowerWorkbench.probPanelTitle')}
            </h3>
          </div>
          <span className="rounded-lg bg-accent/12 px-2.5 py-1 text-xs font-semibold text-text-primary tabular-nums">
            {t('flowerWorkbench.effectiveRateLabel')}：
            {(yieldEstimate.effectiveRate * 100).toFixed(1)}%
          </span>
        </div>

        {/* 出苗规则与产量估算说明 */}
        <div className="flex items-start gap-2 px-3 py-2 text-xs text-text-secondary leading-relaxed">
          <Info className="h-4 w-4 mt-0.5 shrink-0 text-accent" />
          <span>{t('flowerWorkbench.probDisclaimer')}</span>
        </div>

        {/* 浇水加成选择 + 单次基础成功率参考滑块 */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-text-secondary">
                {t('flowerWorkbench.friendWater')}
              </span>
              <span className="font-semibold text-text-primary tabular-nums">
                +{getWaterBonusPct('guest', guestWaterCount)}%
              </span>
            </div>
            <div className="grid grid-cols-5 gap-1">
              {[0, 1, 2, 3, 4].map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => updatePlan({ guestWaterCount: n })}
                  className={clsx(
                    'rounded-lg border py-1 text-xs font-semibold tabular-nums transition-colors',
                    guestWaterCount === n
                      ? handbookSelected
                      : 'border-border bg-bg-secondary text-text-secondary hover:bg-bg-hover',
                  )}
                >
                  {n === 0 ? '0' : t('flowerWorkbench.waterCount', { count: n })}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-text-secondary">
                {t('flowerWorkbench.npcWater')}
              </span>
              <span className="font-semibold text-text-primary tabular-nums">
                +{getWaterBonusPct('npc', npcWaterCount)}%
              </span>
            </div>
            <div className="grid grid-cols-5 gap-1">
              {[0, 1, 2, 3, 4].map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => updatePlan({ npcWaterCount: n })}
                  className={clsx(
                    'rounded-lg border py-1 text-xs font-semibold tabular-nums transition-colors',
                    npcWaterCount === n
                      ? handbookSelected
                      : 'border-border bg-bg-secondary text-text-secondary hover:bg-bg-hover',
                  )}
                >
                  {n === 0 ? '0' : t('flowerWorkbench.waterCount', { count: n })}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="space-y-1">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-text-secondary">
              {t('flowerWorkbench.baseRateLabel')}
            </span>
            <span className="font-mono font-semibold text-text-primary tabular-nums">
              {baseRatePct}%
            </span>
          </div>
          <Slider
            label={t('flowerWorkbench.baseRateLabel')}
            min={2}
            max={25}
            step={1}
            percent
            value={baseRatePct}
            onChange={next => updatePlan({ baseRatePct: next })}
            className="w-full"
          />
        </div>

        {/* 期望 / 不空军率 / 撞格损耗 */}
        <div className="grid grid-cols-3 gap-2.5">
          <div className="px-3 py-2.5">
            <p className="text-caption font-medium text-text-secondary">
              {t('flowerWorkbench.expectedDailyYield')}
            </p>
            <p className="mt-0.5 text-lg font-bold text-text-primary tabular-nums">
              {t('flowerWorkbench.expectedUnit', {
                value: yieldEstimate.expectedTargetYield.toFixed(2),
              })}
            </p>
          </div>
          <div className="px-3 py-2.5">
            <p className="text-caption font-medium text-text-secondary">
              {t('flowerWorkbench.atLeastOneProb')}
            </p>
            <p className="mt-0.5 text-lg font-bold text-text-primary tabular-nums">
              {(yieldEstimate.atLeastOneProb * 100).toFixed(1)}%
            </p>
          </div>
          <div className="px-3 py-2.5">
            <p className="text-caption font-medium text-text-secondary">
              {t('flowerWorkbench.collisionLossLabel')}
            </p>
            <p
              className={clsx(
                'mt-0.5 w-fit rounded px-1 text-lg font-bold tabular-nums text-text-primary',
                yieldEstimate.collisionLoss >= 0.15 && 'bg-warning/15',
              )}
            >
              {t('flowerWorkbench.collisionLossValue', {
                value: yieldEstimate.collisionLoss.toFixed(2),
              })}
            </p>
          </div>
        </div>

        {/* 多目标各花色预计日产细分（多色混种模式下展示） */}
        {yieldEstimate.perTargetYields.length > 1 && (
          <div className="space-y-1.5">
            <p className="text-xs font-semibold text-text-secondary">
              {t('flowerWorkbench.perTargetYieldTitle')}
            </p>
            <div className="flex flex-wrap gap-2">
              {yieldEstimate.perTargetYields.map((item) => (
                <div
                  key={flowerKey(item.family, item.color)}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-accent/35 bg-accent/8 px-2.5 py-1 text-xs"
                >
                  <ColorChip family={item.family} color={item.color} size="sm" />
                  <span className="font-mono font-bold text-text-primary tabular-nums">
                    {t('flowerWorkbench.expectedUnit', {
                      value: item.expectedYield.toFixed(2),
                    })}
                  </span>
                  <span className="text-caption text-text-secondary tabular-nums">
                    ({t('flowerWorkbench.judgmentsCount', { count: item.judgments })})
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* 概率分布柱状图 */}
        <div className="space-y-2 pt-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-semibold text-text-secondary">
              {t('flowerWorkbench.distributionChartTitle')}
            </p>
            <span
              className="rounded-md bg-bg-tertiary px-2 py-0.5 text-micro font-medium text-text-secondary tabular-nums"
              data-mp-tooltip={
                yieldEstimate.estimationMethod === 'exact'
                  ? t('flowerWorkbench.estimationMethodExactHint')
                  : t('flowerWorkbench.estimationMethodSampledHint', {
                      count: yieldEstimate.sampleCount ?? 4096,
                    })
              }
            >
              {yieldEstimate.estimationMethod === 'exact'
                ? t('flowerWorkbench.estimationMethodExact')
                : t('flowerWorkbench.estimationMethodSampled', {
                    count: yieldEstimate.sampleCount ?? 4096,
                  })}
            </span>
          </div>
          <div className="space-y-1.5">
            {yieldEstimate.distribution.map((bin) => {
              const pct = Math.max(0, Math.min(100, bin.prob * 100));
              return (
                <div key={bin.label} className="flex items-center gap-2.5 text-xs">
                  <span className="w-12 shrink-0 text-right font-medium text-text-secondary tabular-nums">
                    {t('flowerWorkbench.distributionBinLabel', { label: bin.label })}
                  </span>
                  <div className="h-3.5 flex-1 overflow-hidden rounded-md bg-bg-tertiary">
                    <div
                      className={clsx(
                        'h-full rounded-md transition-all duration-200',
                        bin.count === 0 ? 'bg-text-muted/45' : 'bg-accent',
                      )}
                      style={{ width: `${Math.max(pct > 0.2 ? 1.5 : 0, pct)}%` }}
                    />
                  </div>
                  <span className="w-12 shrink-0 font-mono font-semibold text-text-primary tabular-nums">
                    {pct.toFixed(1)}%
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* 可触发杂交产出明细 */}
      {evaluation.outcomeCounts.length > 0 && (
        <div className="mp-surface p-4 space-y-3">
          <h3 className="text-sm font-semibold text-text-primary">
            {t('flowerWorkbench.outcomesTitle')}
          </h3>
          <div className="flex flex-wrap gap-2">
            {evaluation.outcomeCounts.map((item) => (
              <div
                key={flowerKey(item.family, item.color)}
                className={clsx(
                  'inline-flex items-center gap-2 rounded-xl border px-3 py-1.5 text-xs',
                  item.isTarget
                    ? 'border-accent/45 bg-accent/10'
                    : 'border-warning/40 bg-warning/10',
                )}
              >
                <ColorChip family={item.family} color={item.color} size="sm" showFamily />
                <span
                  className={clsx(
                    'rounded px-1.5 py-0.5 text-micro font-semibold',
                    item.isTarget
                      ? handbookSelected
                      : 'bg-warning/20 text-text-primary',
                  )}
                >
                  {item.isTarget
                    ? t('flowerWorkbench.targetTag')
                    : t('flowerWorkbench.byproductTag')}
                </span>
                <span className="font-mono font-bold text-text-primary tabular-nums">
                  {t('flowerWorkbench.judgmentsCount', { count: item.judgments })}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
      <fieldset className="min-w-0 space-y-3" disabled={deferredYieldInput !== yieldInput || computing}>
        <FlowerInsights
          input={deferredYieldInput}
          estimate={yieldEstimate}
          available={available}
          restore={restore}
        />
      </fieldset>
    </>
  );
});
