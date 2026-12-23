import { useLayoutEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CheckCheck, Coins, Info, RefreshCw, RotateCcw, ScanLine, Square, Timer, Utensils, Zap } from 'lucide-react';
import { dishScanAvailable, scanDishes, selectDishes, stopCuisineScan, useCuisineScan } from '@/services/cuisineScanService';
import { planDishes, type DishScan } from '@/utils/dishPlan';
import { cuisineById } from '@/utils/handbookCooking';
import { DishTable } from './DishTable';
import { SwitchTrack } from './ui/SwitchTrack';
import { Segmented } from './ui/Segmented';

function ScanTime({ food }: { food: DishScan }) {
  const { t, i18n } = useTranslation();
  const timing = useCuisineScan(state => state.foodTiming);
  useLayoutEffect(() => {
    if (!timing || !('startedAt' in timing)) return;
    // The result table has committed. Queue a task after the browser's paint opportunity.
    let task: number | undefined;
    const frame = requestAnimationFrame(() => {
      task = window.setTimeout(() => {
        if (useCuisineScan.getState().foodTiming !== timing) return;
        useCuisineScan.setState({ foodTiming: { elapsedMs: performance.now() - timing.startedAt } });
      }, 0);
    });
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(task);
    };
  }, [timing]);

  const time = new Date(food.time).toLocaleTimeString(i18n.language);
  const hint = [t('dishShop.timingHint'), time, food.skipped && t('dishShop.skipped', { count: food.skipped })]
    .filter(Boolean).join('\n');
  const duration = timing && 'elapsedMs' in timing
    ? (timing.elapsedMs / 1000).toLocaleString(i18n.language, {
      style: 'unit', unit: 'second', minimumFractionDigits: 2, maximumFractionDigits: 2,
    }) : '—';
  return (
    <span tabIndex={0} data-mp-tooltip={hint} aria-label={duration + ' ' + hint}
      className="inline-flex items-center gap-1.5 whitespace-nowrap font-semibold tabular-nums">
      <Timer size={16} className="text-success" /> {duration}
    </span>
  );
}

export function DishShopPanel() {
  const { t } = useTranslation();
  const { food, kind, messageKind, message, stopping } = useCuisineScan();
  const available = dishScanAvailable();
  const active = kind === 'foodScan' || kind === 'foodSelect';
  const scan = active ? (
    <button className="mp-btn mp-btn-sm mp-btn-danger" disabled={stopping} onClick={stopCuisineScan}>
      <Square size={14} /> {t('cookingWorkbench.inventoryScanStop')}
    </button>
  ) : (
    <button className="mp-btn mp-btn-sm" disabled={!available || !!kind}
      data-mp-tooltip={t('dishShop.hint')} onClick={event => void scanDishes(event.timeStamp)}>
      {food ? <RefreshCw size={15} /> : <ScanLine size={16} />} {t(food ? 'dishShop.rescan' : 'dishShop.scan')}
    </button>
  );
  const status = !available ? t('dishShop.windows')
    : messageKind === 'foodSelect' || messageKind === 'foodScan' ? message : '';
  return (
    <section className="flex min-h-0 flex-1 flex-col gap-3 text-sm text-text-primary">
      {status && <p role="status" className="text-text-secondary">{status}</p>}
      {food?.dishes.length ? (
        <Planner key={food.scan} food={food} disabled={!available || !!kind} scan={scan} />
      ) : <div className="flex flex-col items-center gap-4 py-16 text-center">
        <ScanLine size={36} className="text-accent" />
        <p className="max-w-md leading-relaxed text-text-secondary">
          {food ? t('dishShop.empty') : stopping ? t('dishShop.stopped') : t('dishShop.hint')}
        </p>
        {food && !active && <ScanTime food={food} />}
        {scan}
      </div>}
    </section>
  );
}

function Planner({ food, disabled, scan }: { food: DishScan; disabled: boolean; scan: React.ReactNode }) {
  const { t } = useTranslation();
  const [onlySale, setOnlySale] = useState(false);
  const { draft: { mode, values, buff, miracle, edits }, editPlan } = useCuisineScan();
  const protection = useMemo(() => {
    const reasons = new Map<number, string>();
    for (const dish of food.dishes) {
      const labels = [];
      if (buff && dish.buff) labels.push(t('dishShop.buffKeep'));
      if (miracle && cuisineById.get(dish.name)?.category === 'miracle') labels.push(t('dishShop.miracleKeep'));
      if (labels.length) reasons.set(dish.slot, labels.join(', '));
    }
    return reasons;
  }, [food, buff, miracle, t]);
  const value = Number(values[mode]);
  const valid = values[mode] !== '' && Number.isFinite(value) && value >= 0;
  const plan = useMemo(() => planDishes(food.dishes, { mode, value }, protection, edits),
    [food, mode, value, protection, edits]);
  const short = mode === 'reserve' && plan.stamina < value;
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="inline-flex items-center gap-2">
          <Segmented size="sm" value={mode} onChange={mode => editPlan({ mode })} options={[
            { value: 'ratio', label: t('dishShop.efficiency'), disabled }, { value: 'reserve', label: t('dishShop.reserve'), disabled },
          ]} />
          {mode === 'ratio' && <span>{t('dishShop.keep')}</span>}
          <input className="mp-input mp-control-sm w-20 text-right tabular-nums" type="number" min="0"
            step={mode === 'ratio' ? .1 : 1} aria-label={t('dishShop.' + mode)} value={values[mode]}
            disabled={disabled} onChange={event => editPlan({ values: { ...values, [mode]: event.target.value } })} />
          <span tabIndex={0} data-mp-tooltip={t(mode === 'ratio' ? 'dishShop.ratioHint' : 'dishShop.reserveHint')}>
            <Info size={15} className="text-text-muted" />
          </span>
        </div>
        {([['buffKeep', 'buff', buff], ['miracleKeep', 'miracle', miracle]] as const).map(([key, field, on]) =>
          <button key={key} type="button" role="switch" aria-checked={on}
            className="inline-flex items-center gap-2" disabled={disabled} onClick={() => editPlan({ [field]: !on })}>
            <SwitchTrack compact checked={on} /> {t('dishShop.' + key)}
          </button>)}
        <div className="ml-auto flex items-center gap-3">
          <ScanTime food={food} />
          {scan}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 tabular-nums">
        {([[Zap, 'stamina', plan.stamina], [Utensils, 'count', plan.count], [Coins, 'coins', plan.coins]] as const)
          .map(([Icon, key, number]) => <div key={key} className="flex items-center gap-2">
            <Icon size={17} className={key === 'stamina' ? 'text-success' : key === 'coins' ? 'text-warning' : 'text-accent'} />
            <span className="text-text-secondary">{t('dishShop.' + key)}</span>
            <strong className="text-lg">{valid ? number.toLocaleString() : '—'}</strong>
          </div>)}
        {short && <span role="alert">{t('dishShop.shortage')}</span>}
        <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
          <button type="button" role="switch" aria-checked={onlySale} className="inline-flex items-center gap-2"
            onClick={() => setOnlySale(!onlySale)}>
            <SwitchTrack compact checked={onlySale} /> {t('dishShop.onlySale')}
          </button>
          {edits.size > 0 && <button aria-label={t('dishShop.reset')} data-mp-tooltip={t('dishShop.reset')}
            className="mp-btn mp-btn-sm mp-btn-ghost" disabled={disabled} onClick={() => editPlan({ edits: new Map() })}>
            <RotateCcw size={14} />
          </button>}
          <button className="mp-btn mp-btn-primary" disabled={disabled || !valid || !plan.count || short}
            onClick={() => void selectDishes(food.scan, plan.sell, mode === 'reserve' ? Math.ceil(value) : 0)}>
            <CheckCheck size={16} /> {t('dishShop.select')}
          </button>
        </div>
      </div>
      <DishTable {...{ plan, onlySale, protection, disabled }}
        threshold={valid && mode === 'ratio' ? value : undefined} />
    </>
  );
}
