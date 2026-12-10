import { useEffect, useId, useRef, type ReactNode } from 'react';
import { ArrowLeft, Check, Grid2X2, List, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { ModalPortal, useModalFocusTrap } from '../ui/Modal';
import { HandbookItemIcon } from './HandbookItemIcon';

export type HandbookLayout = 'grid' | 'list';
export type ProgressFilter = 'all' | 'missing' | 'owned';

export const handbookControl = 'rounded-lg border border-border bg-bg-primary px-3 py-2 text-sm text-text-primary hover:border-accent/60';
export const handbookSelected = 'border-accent! bg-accent/15! text-text-primary ring-1 ring-accent/40';
export const handbookGrid = 'grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4';

export function HandbookModal({ open, onClose, onBack, title, children, saveFailed }: {
  open: boolean;
  onClose: () => void;
  onBack?: () => void;
  title: string;
  children: ReactNode;
  saveFailed?: boolean;
}) {
  const { t } = useTranslation();
  const titleId = useId();
  const dialog = useRef<HTMLDivElement>(null);
  useModalFocusTrap({ active: open, containerRef: dialog, onEscape: onBack ?? onClose });
  if (!open) return null;
  return (
    <ModalPortal>
      <div className="fixed inset-0 z-[130] grid place-items-center bg-black/60 p-4 sm:p-6"
        onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
        <div ref={dialog} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
          className="flex max-h-[92vh] w-full max-w-6xl min-w-0 flex-col overflow-hidden rounded-2xl border border-border bg-bg-secondary text-text-primary shadow-2xl">
          <header className="flex items-center justify-between gap-3 border-b border-border p-4 sm:px-6">
            <h2 id={titleId} className="text-lg font-bold">{title}</h2>
            <button type="button" onClick={onClose} className={handbookControl} aria-label={t('handbook.close')}>
              <X size={18} />
            </button>
          </header>
          {saveFailed && <p role="alert" className="border-b border-warning/30 bg-warning/10 px-6 py-2 text-sm text-text-primary">{t('common.workbenchSaveFailed')}</p>}
          <div className="min-h-0 overflow-y-auto p-4 sm:p-6">
            {onBack && <HandbookBack onBack={onBack} />}
            {children}
          </div>
        </div>
      </div>
    </ModalPortal>
  );
}

export function HandbookBack({ onBack }: { onBack: () => void }) {
  const { t } = useTranslation();
  const back = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => back.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);
  return (
    <button ref={back} type="button" className={clsx(handbookControl, 'mb-4 inline-flex items-center gap-2')} onClick={onBack}>
      <ArrowLeft size={16} /> {t('handbook.back')}
    </button>
  );
}

export function HandbookSearch({ value, onChange }: { value: string; onChange: (query: string) => void }) {
  const { t } = useTranslation();
  return <input type="search" aria-label={t('handbook.search')} placeholder={t('handbook.search')}
    className={clsx(handbookControl, 'min-w-0 flex-1 placeholder:text-text-secondary placeholder:opacity-100')}
    value={value} onChange={(event) => onChange(event.target.value)} />;
}

export function HandbookChoice<T extends string>({ value, options, onChange, label }: {
  value: T;
  options: ReadonlyArray<{ id: T; label: string }>;
  onChange: (value: T) => void;
  label: string;
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1.5">
      {options.map((option) => (
        <button key={option.id} type="button" aria-pressed={option.id === value} onClick={() => onChange(option.id)}
          className={clsx(handbookControl, option.id === value && handbookSelected)}>
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function HandbookLayoutToggle({ value, onChange }: { value: HandbookLayout; onChange: (layout: HandbookLayout) => void }) {
  const { t } = useTranslation();
  return (
    <div role="group" aria-label={t('handbook.layout')} className="inline-flex gap-1.5">
      {([['grid', Grid2X2], ['list', List]] as const).map(([mode, Icon]) => (
        <button key={mode} type="button" aria-label={t(`handbook.${mode}`)} aria-pressed={value === mode}
          className={clsx(handbookControl, value === mode && handbookSelected)} onClick={() => onChange(mode)}>
          <Icon size={16} />
        </button>
      ))}
    </div>
  );
}

export function HandbookMark({ checked, label, onToggle }: { checked: boolean; label: string; onToggle: () => void }) {
  return (
    <button type="button" aria-pressed={checked} onClick={onToggle} title={label} aria-label={label}
      className={clsx('grid h-8 w-8 shrink-0 place-items-center rounded-full border bg-bg-primary hover:border-accent',
        checked ? 'border-success text-success' : 'border-border text-text-secondary')}>
      <Check size={16} />
    </button>
  );
}

export function HandbookCard({ name, icon, subtitle, badge, layout = 'grid', onOpen, mark }: {
  name: string;
  icon: string;
  subtitle?: ReactNode;
  badge?: ReactNode;
  layout?: HandbookLayout;
  onOpen: () => void;
  mark?: { checked: boolean; label: string; onToggle: () => void };
}) {
  return (
    <article className="relative min-w-0 rounded-xl border border-border bg-bg-primary hover:border-accent/50">
      <button type="button" onClick={onOpen} className={clsx('flex min-h-24 w-full min-w-0 gap-2 rounded-xl p-3',
        layout === 'grid' ? 'flex-col items-center pt-10 text-center' : 'items-center pr-12 text-left')}>
        <HandbookItemIcon name={icon} size={layout === 'grid' ? 60 : 38} rounded />
        <span className="flex min-w-0 flex-col gap-1">
          {badge && <span className={clsx('border-l-2 border-accent/70 pl-1.5 text-xs font-medium text-text-primary', layout === 'grid' && 'absolute left-3 top-3')}>{badge}</span>}
          <span className="break-words text-sm font-semibold text-text-primary">{name}</span>
          {subtitle && <span className="break-words text-xs text-text-secondary">{subtitle}</span>}
        </span>
      </button>
      {mark && <div className="absolute right-2 top-2"><HandbookMark {...mark} /></div>}
    </article>
  );
}

export function HandbookSection({ title, children, id }: { title: string; children: ReactNode; id?: string }) {
  return (
    <section id={id} className="min-w-0 space-y-3 rounded-xl border border-border bg-bg-primary p-4">
      <h3 className="text-sm font-bold text-text-primary">{title}</h3>
      {children}
    </section>
  );
}

export function HandbookHero({ name, icon, caption, tone = 'accent', children }: {
  name: string;
  icon: string;
  caption?: string;
  tone?: 'accent' | 'success' | 'warning';
  children?: ReactNode;
}) {
  return (
    <section className={clsx('flex flex-wrap items-center gap-4 rounded-xl border border-border bg-gradient-to-br to-bg-primary p-5',
      { accent: 'from-accent/10', success: 'from-success/10', warning: 'from-warning/10' }[tone])}>
      <HandbookItemIcon name={icon} size={88} rounded />
      <div className="min-w-0 flex-1 space-y-2">
        <h3 className="break-words text-2xl font-bold text-text-primary">{name}</h3>
        {caption && <p className="text-sm text-text-secondary">{caption}</p>}
        {children}
      </div>
    </section>
  );
}

export function HandbookLink({ icon, children, onClick, active = false }: {
  icon?: string;
  children: ReactNode;
  onClick?: () => void;
  active?: boolean;
}) {
  const content = <>{icon && <HandbookItemIcon name={icon} size={30} />}<span className="min-w-0">{children}</span></>;
  const className = clsx(handbookControl, 'inline-flex min-w-0 max-w-full items-center gap-2 [overflow-wrap:anywhere] text-left', active && 'border-accent');
  return onClick
    ? <button type="button" className={className} onClick={onClick}>{content}</button>
    : <span className={className}>{content}</span>;
}
