import { useState } from 'react';
import { Award, Check, ChevronDown, Eraser, Sprout } from 'lucide-react';
import clsx from 'clsx';
import { CROP_CATALOG, PLANTING_LEVELS } from '@/catalog/cropPlanting';
import { localizedItemName } from '@/catalog/gameNames';
import { countMarked, isMarked } from '@/records/marks';
import { countText } from '@/utils/uiText';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { handbookSelected } from '@/components/ui/HandbookUI';
import { HandbookItemIcon } from '@/components/items/HandbookItemIcon';
import { useCropLabels } from './useCropLabels';
import type { useCropProgress } from './useCropProgress';

const radiantIds = CROP_CATALOG.flatMap(crop => crop.mutants.map(m => m.fruitId));

export function ProgressPanel({ progress }: { progress: ReturnType<typeof useCropProgress> }) {
  const [confirmClear, setConfirmClear] = useState(false);
  const {
    ownedFruits, totalFruitsCount, plantingLevel, setLevel, toggleOwnedFruit, toggleWholeCropOwned,
    codexPanel, togglePanel, clearOwned,
  } = progress;
  const { t, lang, cropName } = useCropLabels();
  const ownedPct = ownedFruits && Math.round((ownedFruits.size / Math.max(1, totalFruitsCount)) * 100);
  return (
    <div className="mp-surface px-3.5 py-2.5 space-y-2.5" data-crop-progress>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-text-secondary">
        <span className="text-sm font-semibold text-text-primary tabular-nums">
          {t('cropWorkbench.codexProgress', { owned: countText(ownedFruits && ownedFruits.size), total: totalFruitsCount, pct: countText(ownedPct) })}
        </span>
        <span>
          {t('cropWorkbench.codexSub', { radiantOwned: countText(countMarked(ownedFruits, radiantIds)), radiantTotal: radiantIds.length })}
        </span>
        <span className="ml-auto inline-flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => togglePanel('forms')}
            aria-expanded={codexPanel === 'forms'}
            className="mp-btn mp-btn-sm"
            data-crop-forms-toggle
          >
            <Award className="h-3.5 w-3.5 text-accent" />
            {t('cropWorkbench.formsToggle')}
            <ChevronDown className={clsx('h-3.5 w-3.5 transition-transform', codexPanel === 'forms' && 'rotate-180')} />
          </button>
          <button
            type="button"
            onClick={() => togglePanel('levels')}
            aria-expanded={codexPanel === 'levels'}
            className="mp-btn mp-btn-sm"
            data-crop-levels-toggle
          >
            <Sprout className="h-3.5 w-3.5 text-accent" />
            {t('cropWorkbench.levelsToggle', { lv: plantingLevel })}
            <ChevronDown className={clsx('h-3.5 w-3.5 transition-transform', codexPanel === 'levels' && 'rotate-180')} />
          </button>
          <button
            type="button"
            onClick={() => setConfirmClear(true)}
            disabled={!clearOwned}
            className="mp-btn mp-btn-sm mp-btn-ghost"
            data-crop-codex-clear
          >
            <Eraser className="h-3.5 w-3.5" />
            {t('cropWorkbench.codexClear')}
          </button>
          {/* 清空的是全部作物的全部形态，不只当前筛选：先确认，写明影响几种 */}
          <ConfirmDialog
            open={confirmClear}
            title={t('cropWorkbench.codexClear')}
            message={t('cropWorkbench.codexClearConfirm', { count: ownedFruits?.size ?? 0 })}
            confirmText={t('cropWorkbench.codexClear')}
            cancelText={t('common.cancel')}
            destructive
            confirmOnEnter={false}
            onConfirm={() => {
              clearOwned?.();
              setConfirmClear(false);
            }}
            onCancel={() => setConfirmClear(false)}
          />
        </span>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-bg-tertiary">
        <div
          className="h-full rounded-full bg-accent transition-all duration-300"
          style={{ width: `${ownedPct ?? 0}%` }}
        />
      </div>
      {codexPanel === 'levels' && (
        <div className="space-y-2" data-crop-levels>
          <p className="text-xs text-text-secondary">{t('cropWorkbench.currentLevelHint', { lv: plantingLevel })}</p>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,260px),1fr))] gap-3">
            {PLANTING_LEVELS.map((lv) => {
              const reached = plantingLevel >= lv.level;
              const isCurrent = plantingLevel === lv.level;
              return (
                <button
                  key={lv.level}
                  aria-pressed={isCurrent}
                  type="button"
                  onClick={() => setLevel(lv.level)}
                  className={clsx(
                    'rounded-xl border p-3 text-left transition-all space-y-1.5',
                    isCurrent
                      ? handbookSelected
                      : reached
                        ? 'border-success/35 bg-success/8'
                        : 'border-border bg-bg-secondary/65 hover:border-accent/40',
                  )}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-text-primary">
                      Lv.{lv.level}
                    </span>
                    <span className="text-caption font-mono text-text-secondary">
                      {t('cropWorkbench.maxBagsCap', { bags: lv.maxFertilizerBags })}
                    </span>
                  </div>
                  <p className="text-caption text-text-primary font-medium">
                    {t('cropWorkbench.reqPrefix')}: {t(`cropWorkbench.levelRequirements.${lv.level}`)}
                  </p>
                  <p className="text-caption text-text-secondary leading-relaxed">
                    {t(`cropWorkbench.levelUnlocks.${lv.level}`)}
                  </p>
                </button>
              );
            })}
          </div>
        </div>
      )}
      {codexPanel === 'forms' && (
        <div data-crop-forms className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,320px),1fr))] gap-4">
          {CROP_CATALOG.map((crop) => {
            const cnt = countMarked(ownedFruits, crop.fruits.map((f) => f.id));
            const allOwned = cnt === crop.fruits.length;
            return (
              <div
                key={crop.seedId}
                className="mp-surface py-3.5 px-4 space-y-2.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <HandbookItemIcon name={crop.name} size={28} />
                    <span className="text-sm font-bold text-text-primary">{cropName(crop)}</span>
                    <span className="rounded-full bg-bg-tertiary px-2 py-0.5 text-xs font-mono text-text-secondary">
                      {countText(cnt)}/{crop.fruits.length}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => toggleWholeCropOwned(crop.seedId, !allOwned)}
                    disabled={cnt === null}
                    className="text-xs font-semibold text-text-primary hover:underline disabled:opacity-40"
                  >
                    {allOwned
                      ? t('cropWorkbench.unselectCrop')
                      : t('cropWorkbench.selectAllCrop')}
                  </button>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {crop.fruits.map((f, idx) => {
                    const checked = isMarked(ownedFruits, f.id);
                    const isRadiant = idx >= 5;
                    return (
                      <button
                        key={f.id}
                        aria-pressed={checked ?? undefined}
                        disabled={checked === null}
                        type="button"
                        onClick={() => toggleOwnedFruit(f.id)}
                        className={clsx(
                          'inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-xs transition-all',
                          checked
                            ? 'border-success/55 bg-success/12 text-text-primary font-semibold'
                            : isRadiant
                              ? 'border-accent/35 bg-accent/5 text-text-primary hover:border-accent/60'
                              : 'border-border bg-bg-secondary text-text-secondary hover:text-text-primary',
                        )}
                      >
                        {checked && <Check className="h-3 w-3" />}
                        <HandbookItemIcon name={f.name} size={23} />
                        <span>{localizedItemName(f.name, undefined, lang)}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
