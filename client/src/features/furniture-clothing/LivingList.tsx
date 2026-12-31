import type { ReactNode } from 'react';
import { Minus, Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { livingMaterialName, type LivingCatalog } from '@/catalog/livingCatalog';
import { craftAmounts } from '@/records/crafts';
import { NumberInput } from '@/components/ui/FormControls';
import { HandbookItemIcon } from '@/components/items/HandbookItemIcon';

export const GOLD_CLASS = 'text-[var(--mp-chip-gold-text)]';
export const STEP_CLASS =
  'rounded p-1 text-text-secondary hover:bg-bg-hover disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent';
export const ROW_CLASS = 'flex flex-wrap items-center gap-x-3 gap-y-2 py-2';
export const MAIN_CLASS = 'min-w-[180px] flex-1';

/** 愿望单和制作队列的件数输入，右侧各自接移动、移除等操作。 */
export function LivingQuantity({ name, label, count, max, disabled = false, onChange }: {
  name: string;
  label: string;
  count: number;
  max: number;
  disabled?: boolean;
  onChange: (next: number) => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      <button type="button" className={STEP_CLASS} disabled={disabled || count <= 1} onClick={() => onChange(count - 1)}
        aria-label={t('cropWorkbench.decreaseCount', { name })}>
        <Minus className="h-3.5 w-3.5" />
      </button>
      <label>
        <span className="sr-only">{`${label} · ${name}`}</span>
        <NumberInput value={count} min={1} max={max} disabled={disabled} className="!w-14 !px-1 text-center tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none" onChange={(next) => onChange(next)} />
      </label>
      <button type="button" className={STEP_CLASS} disabled={disabled || count >= max} onClick={() => onChange(count + 1)}
        aria-label={t('cropWorkbench.increaseCount', { name })}>
        <Plus className="h-3.5 w-3.5" />
      </button>
    </>
  );
}

export function materialText(catalog: LivingCatalog, id: string, count: number, language: string): string {
  return craftAmounts(catalog.byId.get(id)?.craft ?? {}, count)
    .map(({ material, need }) => `${livingMaterialName(catalog.materialName(material), language)} ×${need}`)
    .join(' · ');
}

export function MaterialChip({ name, language, short = false, children }: {
  name: string;
  language: string;
  short?: boolean;
  children: ReactNode;
}) {
  return (
    <li data-craft-short={short || undefined}
      className={clsx('inline-flex items-center gap-1.5 rounded-md border bg-bg-elevated px-2 py-1 text-xs',
        short ? 'border-warning/50' : 'border-border')}>
      <HandbookItemIcon name={name} size={22} />
      <span className="text-text-primary">{livingMaterialName(name, language)}</span>
      {children}
    </li>
  );
}
