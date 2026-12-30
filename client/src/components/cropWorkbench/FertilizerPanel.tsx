import { useEffect, useMemo, useState, type Dispatch, type SetStateAction } from 'react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { AlertTriangle, ArrowLeft, ArrowRight, Check, Clock, Info, Minus, Plus, Trash2, Wand2 } from 'lucide-react';
import { FertilizerTimerCard } from '@/features/crop/FertilizerTimerCard';
import { formatDuration } from '@/features/crop/duration';
import { Button } from '@/components/ui/Button';
import { Segmented } from '@/components/ui/Segmented';
import { SelectDropdown } from '@/components/ui/SelectDropdown';
import { uiLanguage } from '@/i18n';
import {
  FERTILIZER_MATERIALS,
  FERTILIZER_TYPES,
  MAX_FERTILIZER_INPUT_ITEMS,
  PLANTING_LEVELS,
  evaluateFertilizerBlend,
  evaluateFertilizerDeadline,
  getFertilizerTiersForLevel,
  getFertilizerTiersWithDeadline,
  minutesUntilDeadline,
  recommendFertilizerCombos,
  type FertilizerBlendEvaluation,
  type FertilizerId,
  type FertilizerInputItem,
  type MaterialRank,
  type RecommendedFertilizerCombo,
} from '@/utils/cropPlanting';
import {
  EXTRA_FERTILIZER_MATERIALS,
  EXTRA_FERTILIZER_TYPES,
  resolveExtraCropLocale,
} from '@/utils/cropPlantingLocales';

function useFertilizerLabels() {
  const { t, i18n } = useTranslation();
  const lang = uiLanguage(i18n.language);
  const isZh = lang.toLowerCase().startsWith('zh');
  const extraCropLocale = resolveExtraCropLocale(lang);
  const pickLoc = <T,>(zh: T, en: T, vi: T): T => (lang === 'vi-VN' ? vi : isZh ? zh : en);
  const fertName = (ft: (typeof FERTILIZER_TYPES)[number]) =>
    extraCropLocale ? EXTRA_FERTILIZER_TYPES[extraCropLocale][ft.id].name : pickLoc(ft.zhName, ft.enName, ft.viName);
  const fertCond = (ft: (typeof FERTILIZER_TYPES)[number]) =>
    extraCropLocale ? EXTRA_FERTILIZER_TYPES[extraCropLocale][ft.id].condSummary : pickLoc(ft.condSummaryZh, ft.condSummaryEn, ft.condSummaryVi);
  const fertEffect = (ft: (typeof FERTILIZER_TYPES)[number]) =>
    extraCropLocale ? EXTRA_FERTILIZER_TYPES[extraCropLocale][ft.id].effect : pickLoc(ft.effectZh, ft.effectEn, ft.effectVi);
  const fertPitfall = (ft: (typeof FERTILIZER_TYPES)[number]) =>
    extraCropLocale ? EXTRA_FERTILIZER_TYPES[extraCropLocale][ft.id].pitfall : pickLoc(ft.pitfallZh, ft.pitfallEn, ft.pitfallVi);
  const matName = (mat: (typeof FERTILIZER_MATERIALS)[number]) =>
    extraCropLocale ? (EXTRA_FERTILIZER_MATERIALS[extraCropLocale][mat.id]?.name ?? mat.enName) : pickLoc(mat.zhName, mat.enName, mat.viName);
  const matExamples = (mat: (typeof FERTILIZER_MATERIALS)[number]) =>
    extraCropLocale ? (EXTRA_FERTILIZER_MATERIALS[extraCropLocale][mat.id]?.examples ?? mat.examplesEn) : pickLoc(mat.examplesZh, mat.examplesEn, mat.examplesVi);
  const rankLabels = [
    t('cropWorkbench.rankNormal'),
    t('cropWorkbench.rankGood'),
    t('cropWorkbench.rankPurple'),
    t('cropWorkbench.rankGold'),
  ];
  return { t, fertName, fertCond, fertEffect, fertPitfall, matName, matExamples, rankLabels };
}

interface FertilizerPanelProps {
  inputs: ReturnType<typeof useFertilizerInputs>;
  plantingLevel: number;
  onLevelChange: (level: number) => void;
  onClose: () => void;
  onOpenAssist?: () => void;
}

export function useFertilizerInputs() {
  const [targetFertilizer, setTargetFertilizer] = useState<FertilizerId>('SUPERIOR');
  const [targetBags, setTargetBags] = useState<number>(20);
  const [blendInputs, setBlendInputs] = useState<FertilizerInputItem[]>(() => [
    { materialId: 'withered', rank: 0, count: 2 },
    { materialId: 'crop_fruit', rank: 0, count: 14 },
  ]);
  return { targetFertilizer, setTargetFertilizer, targetBags, setTargetBags, blendInputs, setBlendInputs };
}

function useNow(intervalMs = 30000) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

export function FertilizerPanel({ inputs, plantingLevel, onLevelChange, onClose, onOpenAssist }: FertilizerPanelProps) {
  const { t, fertName } = useFertilizerLabels();
  const { targetFertilizer, setTargetFertilizer, targetBags, setTargetBags, blendInputs, setBlendInputs } = inputs;
  const now = useNow();
  const [view, setView] = useState<'full' | 'wizard'>('full');
  const [deadline, setDeadline] = useState('23:30');

  const fertilizerTiers = useMemo(
    () => getFertilizerTiersForLevel(plantingLevel),
    [plantingLevel],
  );
  const effectiveTargetBags = useMemo(() => {
    const maxBags = fertilizerTiers[fertilizerTiers.length - 1]?.bags ?? 15;
    return Math.min(targetBags, maxBags);
  }, [fertilizerTiers, targetBags]);

  const blendEval = useMemo(
    () => evaluateFertilizerBlend(plantingLevel, blendInputs),
    [plantingLevel, blendInputs],
  );
  const recommendedCombos = useMemo(
    () => recommendFertilizerCombos(plantingLevel, targetFertilizer, effectiveTargetBags),
    [plantingLevel, targetFertilizer, effectiveTargetBags],
  );

  return (
    <div className="@container space-y-4">
      <FertilizerTimerCard onClose={onClose} onOpenAssist={onOpenAssist} />
      <div className="flex justify-end">
        <Segmented<'full' | 'wizard'>
          ariaLabel={t('cropWorkbench.viewWizard')}
          semantic="toggle"
          size="sm"
          options={[
            { value: 'full', label: t('cropWorkbench.viewFull') },
            { value: 'wizard', label: t('cropWorkbench.viewWizard') },
          ]}
          value={view}
          onChange={setView}
        />
      </div>
      {view === 'wizard' ? (
        <FertilizerWizard
          plantingLevel={plantingLevel}
          onLevelChange={onLevelChange}
          targetFertilizer={targetFertilizer}
          onTargetFertilizerChange={setTargetFertilizer}
          now={now}
          deadline={deadline}
          onDeadlineChange={setDeadline}
          onExit={() => setView('full')}
          onApply={(items, bags) => {
            setTargetBags(bags);
            setBlendInputs(items);
            setView('full');
          }}
        />
      ) : (
        <>
          <div className="mp-surface flex flex-wrap items-center justify-between gap-3 p-4 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-text-primary">
                {t('cropWorkbench.plantingLevelLabel')}
              </span>
              <SelectDropdown
                ariaLabel={t('cropWorkbench.plantingLevelLabel')}
                value={String(plantingLevel)}
                onChange={(val) => onLevelChange(Number(val))}
                align="start"
                minMenuWidth={180}
                className="min-w-[152px]"
                triggerClassName="!h-8 !rounded-lg !border-border !bg-bg-secondary !px-2.5 !text-xs !font-semibold !text-text-primary"
                options={PLANTING_LEVELS.map((lv) => ({
                  value: String(lv.level),
                  label: `Lv.${lv.level} (${t('cropWorkbench.maxBagsCap', { bags: lv.maxFertilizerBags })})`,
                }))}
              />
            </div>
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <span className="font-semibold text-text-primary">{t('cropWorkbench.targetFertLabel')}</span>
              <Segmented<FertilizerId>
                ariaLabel={t('cropWorkbench.targetFertLabel')}
                semantic="toggle"
                size="sm"
                className="max-w-full flex-wrap"
                options={FERTILIZER_TYPES.map(ft => ({ value: ft.id, label: fertName(ft) }))}
                value={targetFertilizer}
                onChange={setTargetFertilizer}
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-text-secondary">
                {t('cropWorkbench.targetTierLabel')}
              </span>
              <SelectDropdown
                ariaLabel={t('cropWorkbench.targetTierLabel')}
                value={String(effectiveTargetBags)}
                onChange={(val) => setTargetBags(Number(val))}
                align="end"
                minMenuWidth={210}
                className="min-w-[180px]"
                triggerClassName="!h-8 !rounded-lg !border-border !bg-bg-secondary !px-2.5 !text-xs !font-semibold !text-text-primary tabular-nums"
                options={fertilizerTiers
                  .filter((tr) => tr.bags >= 10)
                  .map((tr) => ({
                    value: String(tr.bags),
                    label: t('cropWorkbench.tierOption', {
                      bags: tr.bags,
                      score: tr.scoreBar,
                      time: formatDuration(tr.minutes, t),
                    }),
                  }))}
              />
            </div>
          </div>
          <DeadlinePlanner
            plantingLevel={plantingLevel}
            now={now}
            deadline={deadline}
            onDeadlineChange={setDeadline}
            currentBags={effectiveTargetBags}
            onPickBags={setTargetBags}
          />
          <div className="grid grid-cols-1 gap-4 @[920px]:grid-cols-12">
            <div className="min-w-0 space-y-4 @[920px]:col-span-7">
              <BlendSummary blendEval={blendEval} />
              <MaterialList blendInputs={blendInputs} setBlendInputs={setBlendInputs} blendEval={blendEval} />
            </div>
            <div className="min-w-0 space-y-4 @[920px]:col-span-5">
              <ComboList
                recommendedCombos={recommendedCombos}
                effectiveTargetBags={effectiveTargetBags}
                onApply={setBlendInputs}
              />
              <FertilizerReference />
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function DeadlinePlanner({ plantingLevel, now, deadline, onDeadlineChange, currentBags, onPickBags }: {
  plantingLevel: number;
  now: Date;
  deadline: string;
  onDeadlineChange: (value: string) => void;
  currentBags: number;
  onPickBags: (bags: number) => void;
}) {
  const { t } = useFertilizerLabels();
  const tiers = useMemo(
    () => getFertilizerTiersWithDeadline(plantingLevel, now, deadline).filter((tier) => tier.bags >= 10),
    [plantingLevel, now, deadline],
  );
  const available = minutesUntilDeadline(now, deadline);
  const fitting = tiers.filter((tier) => tier.status.fits);
  const recommended = fitting.length ? fitting[fitting.length - 1] : null;
  const current = tiers.find((tier) => tier.bags === currentBags) ?? null;
  const presets = ['23:30', '00:00', '08:00'];

  return (
    <div className="mp-surface space-y-3 p-4" data-fertilizer-deadline>
      <div className="flex flex-wrap items-center gap-2">
        <Clock className="h-4 w-4 text-accent" />
        <h3 className="text-sm font-semibold text-text-primary">{t('cropWorkbench.deadlineTitle')}</h3>
        <input
          type="time"
          aria-label={t('cropWorkbench.deadlineLabel')}
          value={deadline}
          onChange={(event) => onDeadlineChange(event.target.value)}
          className="rounded-lg border border-border bg-bg-secondary px-2 py-1 text-xs font-semibold text-text-primary"
        />
        {presets.map((preset) => (
          <button
            key={preset}
            type="button"
            onClick={() => onDeadlineChange(preset)}
            className={clsx(
              'rounded-lg border px-2 py-1 text-xs font-mono tabular-nums transition-colors',
              deadline === preset
                ? 'border-accent bg-accent/15 font-semibold text-text-primary'
                : 'border-border bg-bg-primary text-text-secondary hover:border-accent/60',
            )}
          >
            {preset}
          </button>
        ))}
        {available !== null && (
          <span className="text-xs text-text-secondary">
            {t('cropWorkbench.deadlineRemaining', { time: formatDuration(available, t) })}
          </span>
        )}
      </div>
      <p className="text-xs text-text-secondary">{t('cropWorkbench.deadlineHint')}</p>
      <div className="flex flex-wrap gap-1.5">
        {tiers.map((tier) => (
          <button
            key={tier.bags}
            type="button"
            onClick={() => onPickBags(tier.bags)}
            className={clsx(
              'rounded-lg border px-2 py-1 text-left text-xs transition-colors',
              tier.bags === currentBags
                ? 'border-accent bg-accent/15'
                : 'border-border bg-bg-primary hover:border-accent/60',
            )}
          >
            <span className="font-semibold text-text-primary">
              {t('cropWorkbench.bagsCount', { count: tier.bags })}
            </span>
            <span className="mx-1 text-text-secondary">·</span>
            <span className={tier.status.fits ? 'text-success' : 'text-warning'}>
              {tier.status.fits
                ? t('cropWorkbench.deadlineFinishBy', { time: tier.status.finishClock })
                : t('cropWorkbench.deadlineMisses', { time: tier.status.finishClock })}
            </span>
            {recommended?.bags === tier.bags && (
              <span className="ml-1 rounded bg-success/15 px-1 text-micro font-bold text-text-primary">
                {t('cropWorkbench.deadlineRecommended')}
              </span>
            )}
          </button>
        ))}
      </div>
      {current && !current.status.fits && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-warning/35 bg-warning/10 px-3 py-2 text-xs text-text-primary">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>
            {t('cropWorkbench.deadlineCurrentMisses', {
              bags: currentBags,
              time: current.status.finishClock,
              deadline,
            })}
          </span>
          {recommended && (
            <Button size="sm" variant="secondary" onClick={() => onPickBags(recommended.bags)}>
              {t('cropWorkbench.deadlineUseRecommended', { bags: recommended.bags })}
            </Button>
          )}
        </div>
      )}
      {!recommended && (
        <div className="flex items-start gap-2 rounded-xl border border-warning/35 bg-warning/10 px-3 py-2 text-xs text-text-primary">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{t('cropWorkbench.deadlineNoFit')}</span>
        </div>
      )}
    </div>
  );
}

function FertilizerWizard({ plantingLevel, onLevelChange, targetFertilizer, onTargetFertilizerChange, now, deadline, onDeadlineChange, onApply, onExit }: {
  plantingLevel: number;
  onLevelChange: (level: number) => void;
  targetFertilizer: FertilizerId;
  onTargetFertilizerChange: (id: FertilizerId) => void;
  now: Date;
  deadline: string;
  onDeadlineChange: (value: string) => void;
  onApply: (items: FertilizerInputItem[], bags: number) => void;
  onExit: () => void;
}) {
  const { t, fertName, fertCond, matName, rankLabels } = useFertilizerLabels();
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [wizardBags, setWizardBags] = useState<number | null>(null);
  const [selectedComboId, setSelectedComboId] = useState<string | null>(null);

  const tiers = useMemo(
    () => getFertilizerTiersWithDeadline(plantingLevel, now, deadline).filter((tier) => tier.bags >= 10),
    [plantingLevel, now, deadline],
  );
  const fittingTiers = tiers.filter((tier) => tier.status.fits);
  const recommendedTier = fittingTiers.length ? fittingTiers[fittingTiers.length - 1] : null;
  const effectiveBags = wizardBags ?? recommendedTier?.bags ?? null;
  const combos = useMemo(
    () => (effectiveBags === null ? [] : recommendFertilizerCombos(plantingLevel, targetFertilizer, effectiveBags)),
    [plantingLevel, targetFertilizer, effectiveBags],
  );
  const selectedCombo = combos.find((combo) => combo.id === selectedComboId) ?? null;
  const selectedDeadline = selectedCombo
    ? evaluateFertilizerDeadline(now, deadline, selectedCombo.evalResult.fermentMinutes)
    : null;

  const goStep2 = () => {
    setSelectedComboId(null);
    setStep(2);
  };
  const goStep3 = () => {
    setWizardBags((prev) => prev ?? recommendedTier?.bags ?? null);
    setSelectedComboId(null);
    setStep(3);
  };

  return (
    <div className="mp-surface space-y-4 p-4" data-fertilizer-wizard>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-semibold text-text-secondary">
          {t('cropWorkbench.wizardStepProgress', { current: step })}
        </span>
        <Button size="sm" variant="quiet" onClick={onExit}>
          {t('cropWorkbench.wizardExit')}
        </Button>
      </div>

      {step === 1 && (
        <div className="space-y-3">
          <div>
            <h3 className="text-sm font-semibold text-text-primary">{t('cropWorkbench.wizardStep1Title')}</h3>
            <p className="mt-0.5 text-xs text-text-secondary">{t('cropWorkbench.wizardStep1Hint')}</p>
          </div>
          <div className="grid grid-cols-1 gap-2 @[620px]:grid-cols-3">
            {FERTILIZER_TYPES.map((ft) => (
              <button
                key={ft.id}
                type="button"
                onClick={() => onTargetFertilizerChange(ft.id)}
                aria-pressed={targetFertilizer === ft.id}
                className={clsx(
                  'rounded-xl border p-3 text-left transition-colors',
                  targetFertilizer === ft.id
                    ? 'border-accent bg-accent/15'
                    : 'border-border bg-bg-secondary hover:border-accent/60',
                )}
              >
                <span className="flex items-center gap-2 text-sm font-bold text-text-primary">
                  {targetFertilizer === ft.id && <Check className="h-4 w-4 text-accent" />}
                  {fertName(ft)}
                </span>
                <span className="mt-1 block text-xs leading-relaxed text-text-secondary">{fertCond(ft)}</span>
              </button>
            ))}
          </div>
          <div className="flex justify-end">
            <Button onClick={goStep2} icon={<ArrowRight className="size-3.5" />}>
              {t('cropWorkbench.wizardNext')}
            </Button>
          </div>
        </div>
      )}

      {step === 2 && (
        <div className="space-y-3">
          <div>
            <h3 className="text-sm font-semibold text-text-primary">{t('cropWorkbench.wizardStep2Title')}</h3>
            <p className="mt-0.5 text-xs text-text-secondary">{t('cropWorkbench.wizardStep2Hint')}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-semibold text-text-primary">{t('cropWorkbench.plantingLevelLabel')}</span>
            <SelectDropdown
              ariaLabel={t('cropWorkbench.plantingLevelLabel')}
              value={String(plantingLevel)}
              onChange={(val) => onLevelChange(Number(val))}
              align="start"
              minMenuWidth={180}
              className="min-w-[152px]"
              triggerClassName="!h-8 !rounded-lg !border-border !bg-bg-secondary !px-2.5 !text-xs !font-semibold !text-text-primary"
              options={PLANTING_LEVELS.map((lv) => ({
                value: String(lv.level),
                label: `Lv.${lv.level} (${t('cropWorkbench.maxBagsCap', { bags: lv.maxFertilizerBags })})`,
              }))}
            />
          </div>
          <DeadlinePlanner
            plantingLevel={plantingLevel}
            now={now}
            deadline={deadline}
            onDeadlineChange={onDeadlineChange}
            currentBags={effectiveBags ?? -1}
            onPickBags={setWizardBags}
          />
          {effectiveBags === null && (
            <div className="flex items-start gap-2 rounded-xl border border-warning/35 bg-warning/10 px-3 py-2 text-xs text-text-primary">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{t('cropWorkbench.wizardNoTier')}</span>
            </div>
          )}
          <div className="flex justify-between">
            <Button variant="secondary" onClick={() => setStep(1)} icon={<ArrowLeft className="size-3.5" />}>
              {t('cropWorkbench.wizardPrev')}
            </Button>
            <Button onClick={goStep3} disabled={effectiveBags === null} icon={<ArrowRight className="size-3.5" />}>
              {t('cropWorkbench.wizardNext')}
            </Button>
          </div>
        </div>
      )}

      {step === 3 && (
        <div className="space-y-3">
          <div>
            <h3 className="text-sm font-semibold text-text-primary">{t('cropWorkbench.wizardStep3Title')}</h3>
            <p className="mt-0.5 text-xs leading-relaxed text-text-secondary">{t('cropWorkbench.wizardStep3Hint')}</p>
          </div>
          {selectedCombo && selectedDeadline ? (
            <div className="space-y-3 rounded-xl border border-accent/45 bg-accent/8 p-3">
              <div className="flex flex-wrap items-center gap-2">
                <Check className="h-4 w-4 text-accent" />
                <h4 className="text-sm font-bold text-text-primary">{t('cropWorkbench.wizardFinalTitle')}</h4>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {selectedCombo.items.map((it, i) => {
                  const mat = FERTILIZER_MATERIALS.find((m) => m.id === it.materialId);
                  return (
                    <span key={i} className="rounded-lg border border-border bg-bg-primary px-2 py-0.5 text-xs font-medium text-text-primary">
                      {mat ? matName(mat) : it.materialId} ({rankLabels[it.rank]}) ×{it.count}
                    </span>
                  );
                })}
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs text-text-secondary tabular-nums">
                <span>
                  N:{selectedCombo.evalResult.totalN} P:{selectedCombo.evalResult.totalP} K:
                  {selectedCombo.evalResult.totalK}
                </span>
                <span>·</span>
                <span>
                  {t('cropWorkbench.comboItemsCount', {
                    count: selectedCombo.evalResult.totalItems,
                    max: MAX_FERTILIZER_INPUT_ITEMS,
                  })}
                </span>
                <span>·</span>
                <span className="font-semibold text-text-primary">
                  {t('cropWorkbench.wizardFinalSummary', {
                    bags: selectedCombo.evalResult.outputBags,
                    time: formatDuration(selectedCombo.evalResult.fermentMinutes, t),
                    finish: selectedDeadline.finishClock,
                  })}
                </span>
                <span
                  className={clsx(
                    'rounded px-1 font-semibold text-text-primary',
                    selectedDeadline.fits ? 'bg-success/15' : 'bg-warning/15',
                  )}
                >
                  {selectedDeadline.fits
                    ? t('cropWorkbench.deadlineFits')
                    : t('cropWorkbench.deadlineMisses', { time: selectedDeadline.finishClock })}
                </span>
              </div>
              <div className="flex flex-wrap justify-end gap-2">
                <Button variant="secondary" onClick={() => setSelectedComboId(null)}>
                  {t('cropWorkbench.wizardReselect')}
                </Button>
                <Button onClick={() => onApply(selectedCombo.items, selectedCombo.evalResult.outputBags)}>
                  {t('cropWorkbench.wizardApply')}
                </Button>
              </div>
            </div>
          ) : (
            <div className="space-y-2">
              {combos.map((combo) => (
                <button
                  key={combo.id}
                  type="button"
                  onClick={() => setSelectedComboId(combo.id)}
                  className="block w-full space-y-2 rounded-xl border border-border bg-bg-secondary p-3 text-left transition-colors hover:border-accent/60"
                >
                  <span className="flex flex-wrap items-start justify-between gap-2">
                    <span>
                      <span className="block text-sm font-bold text-text-primary">
                        {t(`chrome.crop.combo.${combo.titleKey}`)}
                      </span>
                      <span className="mt-0.5 block text-xs text-text-secondary">
                        {t(`chrome.crop.combo.${combo.noteKey}`)}
                      </span>
                    </span>
                    <span className="rounded-lg border border-accent/45 bg-accent/10 px-2 py-1 text-xs font-semibold text-text-primary">
                      {t('cropWorkbench.wizardChooseCombo')}
                    </span>
                  </span>
                  <span className="flex flex-wrap gap-1.5">
                    {combo.items.map((it, i) => {
                      const mat = FERTILIZER_MATERIALS.find((m) => m.id === it.materialId);
                      return (
                        <span key={i} className="rounded-lg border border-border bg-bg-primary px-2 py-0.5 text-xs font-medium text-text-primary">
                          {mat ? matName(mat) : it.materialId} ({rankLabels[it.rank]}) ×{it.count}
                        </span>
                      );
                    })}
                  </span>
                  <span className="flex flex-wrap items-center gap-2 text-caption font-mono text-text-secondary tabular-nums">
                    <span>
                      N:{combo.evalResult.totalN} P:{combo.evalResult.totalP} K:
                      {combo.evalResult.totalK}
                    </span>
                    <span>·</span>
                    <span>
                      {t('cropWorkbench.comboItemsCount', {
                        count: combo.evalResult.totalItems,
                        max: MAX_FERTILIZER_INPUT_ITEMS,
                      })}
                    </span>
                    <span>·</span>
                    <span className="font-semibold text-text-primary">
                      {t('cropWorkbench.bagsCount', { count: combo.evalResult.outputBags })}
                    </span>
                  </span>
                </button>
              ))}
            </div>
          )}
          {!selectedCombo && (
            <div className="flex justify-between">
              <Button
                variant="secondary"
                onClick={() => {
                  setSelectedComboId(null);
                  setStep(2);
                }}
                icon={<ArrowLeft className="size-3.5" />}
              >
                {t('cropWorkbench.wizardPrev')}
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function BlendSummary({ blendEval }: { blendEval: FertilizerBlendEvaluation }) {
  const { t, fertName } = useFertilizerLabels();
  return (
    <div className="mp-surface p-4 space-y-4">
      <div className="grid grid-cols-2 gap-3 @[500px]:grid-cols-4">
        <div className="px-3 py-2.5">
          <p className="text-caption text-text-secondary">
            {t('cropWorkbench.outputBagsLabel')}
          </p>
          <p className="mt-0.5 text-xl font-bold text-text-primary tabular-nums">
            {t('cropWorkbench.bagsCount', { count: blendEval.outputBags })}
          </p>
        </div>
        <div className="px-3 py-2.5">
          <p className="text-caption text-text-secondary">
            {t('cropWorkbench.fermentTimeLabel')}
          </p>
          <p className="mt-0.5 text-base font-bold text-text-primary tabular-nums">
            {formatDuration(blendEval.fermentMinutes, t)}
          </p>
        </div>
        <div className="px-3 py-2.5">
          <p className="text-caption text-text-secondary">
            {t('cropWorkbench.totalScoreLabel')}
          </p>
          <p className="mt-0.5 text-xl font-bold text-text-primary tabular-nums">
            {blendEval.totalScore}
          </p>
        </div>
        <div className="px-3 py-2.5">
          <p className="text-caption text-text-secondary">
            {t('cropWorkbench.overflowLabel')}
          </p>
          <p
            className={clsx(
              'mt-0.5 w-fit rounded px-1 text-xl font-bold tabular-nums text-text-primary',
              blendEval.overflowScore > 0 ? 'bg-warning/15' : 'bg-success/15',
            )}
          >
            {blendEval.overflowScore}
          </p>
        </div>
      </div>

      {/* N / P / K 进度条 */}
      <div className="grid grid-cols-1 gap-2.5 @[450px]:grid-cols-3">
        {[
          {
            key: 'N',
            label: t('cropWorkbench.npkN'),
            value: blendEval.totalN,
            threshold: 8,
            hit: blendEval.totalN >= 8,
          },
          {
            key: 'P',
            label: t('cropWorkbench.npkP'),
            value: blendEval.totalP,
            threshold: 6,
            hit: blendEval.totalP >= 6,
          },
          {
            key: 'K',
            label: t('cropWorkbench.npkK'),
            value: blendEval.totalK,
            threshold: 2,
            hit: blendEval.totalK >= 2,
          },
        ].map((bar) => (
          <div
            key={bar.key}
            className={clsx(
              'rounded-xl border px-3 py-2 space-y-1',
              bar.hit
                ? 'border-success/45 bg-success/10'
                : 'border-border bg-bg-secondary/70',
            )}
          >
            <div className="flex flex-wrap items-center justify-between gap-x-1 text-xs tabular-nums">
              <span className="font-semibold text-text-primary">{bar.label}</span>
              <span
                className={clsx(
                  'font-mono font-bold',
                  bar.hit ? 'text-text-primary' : 'text-text-secondary',
                )}
              >
                {bar.value} / {bar.threshold}
              </span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-bg-tertiary">
              <div
                className={clsx(
                  'h-full rounded-full transition-all',
                  bar.hit ? 'bg-success' : 'bg-accent/70',
                )}
                style={{
                  width: `${Math.min(100, (bar.value / bar.threshold) * 100)}%`,
                }}
              />
            </div>
          </div>
        ))}
      </div>

      {/* 3 种肥料概率分布 */}
      <div className="space-y-2">
        {FERTILIZER_TYPES.map((ft) => {
          const pct = blendEval.probabilities[ft.id] * 100;
          const boosted = blendEval.triggeredBonus === ft.id;
          return (
            <div key={ft.id} className="flex items-center gap-2.5 text-xs">
              <span className="w-36 max-w-[42%] shrink-0 font-semibold text-text-primary truncate">
                {fertName(ft)}
              </span>
              <div className="h-3.5 flex-1 overflow-hidden rounded-md bg-bg-tertiary">
                <div
                  className={clsx(
                    'h-full rounded-md transition-all',
                    boosted ? 'bg-success' : 'bg-accent',
                  )}
                  style={{ width: `${pct}%` }}
                />
              </div>
              <span className="w-16 shrink-0 text-right font-mono font-bold tabular-nums text-text-primary">
                {pct.toFixed(1)}%
              </span>
              {boosted && (
                <span className="shrink-0 rounded bg-success/15 px-1.5 py-0.5 text-micro font-bold text-text-primary">
                  +20%
                </span>
              )}
            </div>
          );
        })}
      </div>

      {blendEval.exceedsItemLimit && (
        <div className="flex items-start gap-2 rounded-xl border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-text-primary">
          <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0 text-danger" />
          <span>
            {t('cropWorkbench.inputLimitExceeded', {
              count: blendEval.totalItems,
              max: MAX_FERTILIZER_INPUT_ITEMS,
            })}
          </span>
        </div>
      )}

      {blendEval.nextTier && blendEval.overflowScore > 0 && (
        <div className="flex items-start gap-2 rounded-xl border border-warning/35 bg-warning/10 px-3 py-2 text-xs text-text-primary">
          <Info className="h-4 w-4 mt-0.5 shrink-0" />
          <span>
            {t('cropWorkbench.overflowTip', {
              overflow: blendEval.overflowScore,
              need: blendEval.pointsToNextTier,
              nextBags: blendEval.nextTier.bags,
            })}
          </span>
        </div>
      )}
    </div>
  );
}

function MaterialList({ blendInputs, setBlendInputs, blendEval }: {
  blendInputs: FertilizerInputItem[];
  setBlendInputs: Dispatch<SetStateAction<FertilizerInputItem[]>>;
  blendEval: FertilizerBlendEvaluation;
}) {
  const { t, matName, matExamples, rankLabels } = useFertilizerLabels();
  const updateBlendMaterial = (materialId: string, rank: MaterialRank, delta: number) => {
    setBlendInputs((prev) => {
      const currentTotal = prev.reduce((sum, it) => sum + Math.max(0, it.count), 0);
      const allowedDelta =
        delta > 0 ? Math.min(delta, Math.max(0, MAX_FERTILIZER_INPUT_ITEMS - currentTotal)) : delta;
      if (allowedDelta === 0) return prev;
      const idx = prev.findIndex((it) => it.materialId === materialId && it.rank === rank);
      if (idx === -1) {
        if (allowedDelta <= 0) return prev;
        return [...prev, { materialId, rank, count: allowedDelta }];
      }
      const nextCount = Math.max(0, prev[idx].count + allowedDelta);
      if (nextCount === 0) {
        return prev.filter((_, i) => i !== idx);
      }
      const copy = [...prev];
      copy[idx] = { ...copy[idx], count: nextCount };
      return copy;
    });
  };

  return (
    <div className="mp-surface p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-text-primary">
          {t('cropWorkbench.customInputTitle')}
        </h3>
        <div className="flex items-center gap-2">
          <span
            className={clsx(
              'rounded-lg border px-2 py-1 text-xs font-mono font-semibold tabular-nums',
              blendEval.exceedsItemLimit
                ? 'border-danger/45 bg-danger/10 text-danger'
                : blendEval.totalItems >= MAX_FERTILIZER_INPUT_ITEMS
                  ? 'border-warning/45 bg-warning/15 text-text-primary'
                  : 'border-border bg-bg-secondary text-text-secondary',
            )}
          >
            {t('cropWorkbench.inputCountBadge', {
              count: blendEval.totalItems,
              max: MAX_FERTILIZER_INPUT_ITEMS,
            })}
          </span>
          <Button size="sm" icon={<Trash2 className="size-3.5" />} onClick={() => setBlendInputs([])}>
            {t('cropWorkbench.clearAll')}
          </Button>
        </div>
      </div>

      <div className="space-y-2">
        {FERTILIZER_MATERIALS.map((mat) => {
          const rank0 =
            blendInputs.find((i) => i.materialId === mat.id && i.rank === 0)?.count ??
            0;
          const rank1 =
            blendInputs.find((i) => i.materialId === mat.id && i.rank === 1)?.count ??
            0;
          const hasAny = rank0 + rank1 > 0;
          return (
            <div
              key={mat.id}
              className={clsx(
                'rounded-xl border px-3 py-2.5 flex flex-wrap items-center justify-between gap-2',
                hasAny
                  ? 'border-accent/45 bg-accent/8'
                  : 'border-border/75 bg-bg-secondary/60',
              )}
            >
              <div className="min-w-0 flex-auto basis-44">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-xs font-semibold text-text-primary">
                    {matName(mat)}
                  </span>
                  <span className="text-caption font-mono text-text-secondary">
                    N:{mat.nByRank[0]} P:{mat.pByRank[0]} K:{mat.kByRank[0]} ·{' '}
                    {t('cropWorkbench.scoreShort', { val: mat.scoreByRank[0] })}
                  </span>
                </div>
                <p className="text-caption text-text-secondary truncate">
                  {matExamples(mat)}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {([0, 1] as const).map((rk) => {
                  const cnt = rk === 0 ? rank0 : rank1;
                  return (
                    <div
                      key={rk}
                      className="inline-flex items-center gap-1 rounded-lg border border-border bg-bg-primary px-1.5 py-1 text-xs"
                    >
                      <span className="text-micro text-text-secondary">
                        {rankLabels[rk]}
                      </span>
                      <button
                        type="button"
                        disabled={cnt === 0}
                        aria-label={t('cropWorkbench.decreaseCount', { name: `${matName(mat)} ${rankLabels[rk]}` })}
                        onClick={() => updateBlendMaterial(mat.id, rk, -1)}
                        className="rounded p-0.5 text-text-secondary hover:bg-bg-hover disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        <Minus className="h-3 w-3" />
                      </button>
                      <span className="w-5 text-center font-mono font-bold tabular-nums">
                        {cnt}
                      </span>
                      <button
                        type="button"
                        disabled={blendEval.totalItems >= MAX_FERTILIZER_INPUT_ITEMS}
                        data-mp-tooltip=""
                        aria-label={
                          blendEval.totalItems >= MAX_FERTILIZER_INPUT_ITEMS
                            ? t('cropWorkbench.inputLimitReached', {
                                max: MAX_FERTILIZER_INPUT_ITEMS,
                              })
                            : t('cropWorkbench.increaseCount', { name: `${matName(mat)} ${rankLabels[rk]}` })
                        }
                        onClick={() => updateBlendMaterial(mat.id, rk, 1)}
                        className="rounded p-0.5 text-text-secondary hover:bg-bg-hover disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent"
                      >
                        <Plus className="h-3 w-3" />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function ComboList({ recommendedCombos, effectiveTargetBags, onApply }: {
  recommendedCombos: RecommendedFertilizerCombo[];
  effectiveTargetBags: number;
  onApply: (items: FertilizerInputItem[]) => void;
}) {
  const { t, matName, rankLabels } = useFertilizerLabels();
  return (
    <div className="mp-surface p-4 space-y-3">
      <div className="flex items-center gap-2">
        <Wand2 className="h-4 w-4 text-accent" />
        <h3 className="text-sm font-semibold text-text-primary">
          {t('cropWorkbench.recommendedCombosTitle', { bags: effectiveTargetBags })}
        </h3>
      </div>
      <p className="text-xs leading-relaxed text-text-secondary">
        {t('cropWorkbench.recommendationSafetyNote')}
      </p>

      <div className="space-y-2.5">
        {recommendedCombos.map((combo) => (
          <div
            key={combo.id}
            className="space-y-2 border-t border-border/70 pt-3"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h4 className="text-sm font-bold text-text-primary">
                  {t(`chrome.crop.combo.${combo.titleKey}`)}
                </h4>
                <p className="mt-0.5 text-xs text-text-secondary leading-relaxed">
                  {t(`chrome.crop.combo.${combo.noteKey}`)}
                </p>
              </div>
              <Button size="sm" variant="secondary" className="shrink-0" onClick={() => onApply(combo.items)}>
                {t('cropWorkbench.applyCombo')}
              </Button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {combo.items.map((it, i) => {
                const mat = FERTILIZER_MATERIALS.find((m) => m.id === it.materialId);
                return (
                  <span
                    key={i}
                    className="rounded-lg border border-border bg-bg-primary px-2 py-0.5 text-xs font-medium text-text-primary"
                  >
                    {mat ? matName(mat) : it.materialId} (
                    {rankLabels[it.rank]}) ×{it.count}
                  </span>
                );
              })}
            </div>
            <div className="flex flex-wrap items-center gap-2 text-caption font-mono text-text-secondary tabular-nums">
              <span>
                N:{combo.evalResult.totalN} P:{combo.evalResult.totalP} K:
                {combo.evalResult.totalK}
              </span>
              <span>·</span>
              <span>
                {t('cropWorkbench.comboItemsCount', {
                  count: combo.evalResult.totalItems,
                  max: MAX_FERTILIZER_INPUT_ITEMS,
                })}
              </span>
              <span>·</span>
              <span className="text-text-primary font-semibold">
                {t('cropWorkbench.bagsCount', { count: combo.evalResult.outputBags })}
              </span>
              <span>·</span>
              <span
                className={clsx('rounded px-1 text-text-primary',
                  combo.evalResult.outputBags === effectiveTargetBags && combo.evalResult.overflowScore === 0
                    ? 'bg-success/15 font-semibold'
                    : 'bg-warning/15',
                )}
              >
                {combo.evalResult.outputBags === effectiveTargetBags && combo.evalResult.overflowScore === 0
                  ? t('cropWorkbench.exactFertilizerTier')
                  : t('cropWorkbench.overflowShort', { val: combo.evalResult.overflowScore })}
              </span>
              {combo.evalResult.outputBags !== effectiveTargetBags && (
                <span className="text-warning">
                  {t('cropWorkbench.fertilizerTierDiffers', { count: effectiveTargetBags })}
                </span>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function FertilizerReference() {
  const { t, fertName, fertCond, fertEffect, fertPitfall } = useFertilizerLabels();
  return (
    <div className="mp-surface p-4 space-y-2.5">
      <h3 className="text-sm font-semibold text-text-primary">
        {t('cropWorkbench.fertPitfallsTitle')}
      </h3>
      {FERTILIZER_TYPES.map((ft) => (
        <div
          key={ft.id}
          className="space-y-1 border-t border-border/70 pt-3 text-xs"
        >
          <div className="font-bold text-text-primary">
            {fertName(ft)}
          </div>
          <p className="text-text-secondary">
            {fertCond(ft)}
          </p>
          <p className="text-text-primary">{fertEffect(ft)}</p>
          <p className="text-text-primary flex items-start gap-1">
            <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0" />
            <span>{fertPitfall(ft)}</span>
          </p>
        </div>
      ))}
    </div>
  );
}
