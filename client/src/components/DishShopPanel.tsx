import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CheckCheck, Coins, RotateCcw, ScanLine, Square, Utensils, Zap } from 'lucide-react';
import { cuisineScanAvailable, scanDishes, selectDishes, stopCuisineScan, useCuisineScan } from '@/services/cuisineScanService';
import { planDishes, type DishScan, type Policy } from '@/utils/dishPlan';
import { cuisineById } from '@/utils/handbookCooking';
import { getRecipeName } from '@/utils/cuisineRecipes';
import { Segmented } from './ui/Segmented';

export function DishShopPanel() {
  const { t } = useTranslation();
  const { food, kind, messageKind, message, stopping } = useCuisineScan();
  const available = cuisineScanAvailable();
  const active = kind === 'foodScan' || kind === 'foodSelect';
  return (
    <section className="shrink-0 space-y-4 text-sm text-text-primary">
      <div className="flex flex-wrap items-center gap-3">
        {active ? (
          <button className="mp-btn mp-btn-sm mp-btn-danger" disabled={stopping} onClick={stopCuisineScan}>
            <Square size={14} /> {t('cookingWorkbench.inventoryScanStop')}
          </button>
        ) : (
          <button className="mp-btn mp-btn-sm" disabled={!available || !!kind} onClick={() => void scanDishes()}>
            <ScanLine size={16} className="text-accent" /> {t('dishShop.scan')}
          </button>
        )}
        <span className="text-text-secondary" role="status">
          {!available ? t('cookingWorkbench.inventoryScanDesktopOnly')
            : messageKind === 'foodScan' || messageKind === 'foodSelect' ? message : ''}
        </span>
        {food && <span className="ml-auto text-xs text-text-muted">
          {new Date(food.time).toLocaleString()}　{t('dishShop.skipped', { count: food.skipped })}
        </span>}
      </div>
      <p className="text-text-secondary">{active ? t('dishShop.stopped') : t('dishShop.hint')}</p>
      {food && (food.dishes.length
        ? <Planner key={food.scan} food={food} disabled={!available || !!kind} />
        : <p>{t('dishShop.empty')}</p>)}
    </section>
  );
}

function Planner({ food, disabled }: { food: DishScan; disabled: boolean }) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<Policy['mode']>('ratio');
  const [values, setValues] = useState({ ratio: '2', reserve: '5000' });
  const [buff, setBuff] = useState(false);
  const [perfect, setPerfect] = useState(false);
  const [edits, setEdits] = useState(new Map<string, number>());
  const protectedSlots = useMemo(() => new Set(food.dishes.filter(
    d => (d.buff && buff) || (d.perfect && perfect),
  ).map(d => d.slot)), [food, buff, perfect]);
  const value = Number(values[mode]);
  const valid = values[mode] !== '' && Number.isFinite(value) && value >= 0;
  const plan = useMemo(() => planDishes(food.dishes, { mode, value }, protectedSlots, edits),
    [food, mode, value, protectedSlots, edits]);
  const short = mode === 'reserve' && plan.stamina < value;
  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <Segmented size="sm" value={mode} onChange={setMode} options={[
          { value: 'ratio', label: t('dishShop.ratio') }, { value: 'reserve', label: t('dishShop.reserve') },
        ]} />
        <input className="mp-input w-24 text-right tabular-nums" type="number" min="0"
          step={mode === 'ratio' ? .1 : 1} aria-label={t('dishShop.' + mode)} value={values[mode]}
          onChange={event => setValues({ ...values, [mode]: event.target.value })} />
        <label className="inline-flex items-center gap-2">
          <input type="checkbox" checked={buff} onChange={e => setBuff(e.target.checked)} />
          {t('dishShop.buffKeep')}
        </label>
        <label className="inline-flex items-center gap-2">
          <input type="checkbox" checked={perfect} onChange={e => setPerfect(e.target.checked)} />
          {t('dishShop.perfectKeep')}
        </label>
        {edits.size > 0 && <button className="mp-btn mp-btn-sm" onClick={() => setEdits(new Map())}>
          <RotateCcw size={14} /> {t('dishShop.reset')}
        </button>}
      </div>
      <p className="text-xs text-text-secondary">{t(mode === 'ratio' ? 'dishShop.ratioHint' : 'dishShop.reserveHint')}</p>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 tabular-nums">
        {([[Zap, 'stamina', plan.stamina], [Utensils, 'count', plan.count], [Coins, 'coins', plan.coins]] as const)
          .map(([Icon, key, number]) => <div key={key} className="flex items-center gap-2">
            <Icon size={16} className="text-accent" />
            <span className="text-text-secondary">{t('dishShop.' + key)}</span>
            <strong className="text-lg">{valid ? number.toLocaleString() : '—'}</strong>
          </div>)}
        {short && <span role="alert">{t('dishShop.shortage')}</span>}
        <button className="mp-btn mp-btn-primary ml-auto" disabled={disabled || !valid || !plan.count || short}
          onClick={() => void selectDishes(food.scan, plan.sell)}>
          <CheckCheck size={16} /> {t('dishShop.select')}
        </button>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full whitespace-nowrap text-right tabular-nums">
          <thead className="text-xs text-text-muted"><tr>
            {['name', 'energy', 'price', 'ratio', 'owned', 'sale'].map(key => (
              <th key={key} className="px-2 py-2 font-medium first:text-left">{t('dishShop.' + key)}</th>
            ))}
          </tr></thead>
          <tbody>
            {plan.groups.map(({ dish, price, indices, key, ratio, sell }) => {
              const recipe = cuisineById.get(dish.name);
              const name = recipe ? getRecipeName(recipe) : dish.name;
              return (
                <tr key={key} className="border-t border-border/50 hover:bg-accent/5">
                  <td className="px-2 py-2 text-left font-medium">
                    {name}
                    {dish.perfect && <span className="ml-2 text-xs text-accent">{t('dishShop.perfect')}</span>}
                    {dish.buff && <span className="ml-2 text-xs text-accent">{t('dishShop.buff')}</span>}
                  </td>
                  <td className="px-2">{dish.stamina}</td>
                  <td className="px-2">{price}</td>
                  <td className="px-2 font-semibold">{ratio.toFixed(3)}</td>
                  <td className="px-2">{indices.length}</td>
                  <td className="px-2">
                    <input type="number" min="0" max={indices.length} step="1" value={sell}
                      disabled={protectedSlots.has(dish.slot) || disabled}
                      aria-label={[name, price, t('dishShop.sale')].join(' ')}
                      className={'mp-input w-16 text-right ' + (edits.has(key) ? 'text-accent' : '')}
                      onChange={e => {
                        const next = new Map(edits);
                        if (e.target.value === '') next.delete(key);
                        else next.set(key, Number(e.target.value));
                        setEdits(next);
                      }} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
