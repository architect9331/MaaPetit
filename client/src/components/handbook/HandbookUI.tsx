import { useEffect, useId, useRef, type ReactNode } from 'react';
import { ArrowLeft, Check, Grid2X2, List, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { ModalPortal, useModalFocusTrap } from '../ui/Modal';
import { HandbookItemIcon } from './HandbookItemIcon';

export type HandbookLayout = 'grid' | 'list';
export type ProgressFilter = 'all' | 'missing' | 'owned';

export const handbookControl =
  'rounded-[8px] border border-border bg-bg-elevated px-3 py-1.5 text-[13px] text-text-primary hover:border-border-strong transition-colors';
export const handbookSelected =
  'border-accent! bg-accent/15! text-text-primary font-semibold ring-1 ring-accent/35';
export const handbookGrid = 'grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5';

export function WorkbenchBackPill({
  label,
  onClick,
}: {
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex h-7 items-center gap-1.5 rounded-full border border-border bg-bg-elevated px-2.5 text-[12px] font-medium text-text-secondary hover:border-accent/50 hover:text-accent transition-colors whitespace-nowrap shrink-0"
    >
      <ArrowLeft className="h-3.5 w-3.5 shrink-0" />
      <span>返回 {label}</span>
    </button>
  );
}

export function HandbookModal({
  open,
  onClose,
  onBack,
  title,
  children,
  saveFailed,
  variant = 'modal',
  headerExtra,
  backBanner,
  noBodyPadding = false,
}: {
  open: boolean;
  onClose: () => void;
  onBack?: () => void;
  title: string;
  children: ReactNode;
  saveFailed?: boolean;
  variant?: 'modal' | 'page';
  headerExtra?: ReactNode;
  backBanner?: ReactNode;
  noBodyPadding?: boolean;
}) {
  const { t } = useTranslation();
  const titleId = useId();
  const dialog = useRef<HTMLDivElement>(null);
  const isPage = variant === 'page';

  useModalFocusTrap({ active: open && !isPage, containerRef: dialog, onEscape: onBack ?? onClose });
  if (!open) return null;

  if (isPage) {
    return (
      <div className="flex-1 min-h-0 flex flex-col bg-bg-canvas text-text-primary overflow-hidden">
        <header className="mp-page-header">
          <div className="mp-page-header-left">
            {backBanner}
            <h1 id={titleId} className="mp-page-title">
              {title}
            </h1>
          </div>
          {headerExtra && <div className="mp-page-header-right">{headerExtra}</div>}
        </header>
        {saveFailed && (
          <p
            role="alert"
            className="shrink-0 border-b border-warning/30 bg-warning/10 px-6 py-2 text-xs text-text-primary"
          >
            {t('common.workbenchSaveFailed')}
          </p>
        )}
        <div
          className={clsx(
            'flex-1 min-h-0 flex flex-col',
            noBodyPadding ? 'overflow-hidden' : 'overflow-y-auto px-6 py-5',
          )}
        >
          {children}
        </div>
      </div>
    );
  }

  return (
    <ModalPortal>
      <div
        className="fixed inset-0 z-[130] grid place-items-center bg-black/60 p-4 sm:p-6"
        onMouseDown={(event) => {
          if (event.target === event.currentTarget) onClose();
        }}
      >
        <div
          ref={dialog}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          tabIndex={-1}
          className="flex max-h-[92vh] w-full max-w-6xl min-w-0 flex-col overflow-hidden rounded-2xl border border-border bg-bg-secondary text-text-primary shadow-2xl"
        >
          <header className="flex items-center justify-between gap-3 border-b border-border p-4 sm:px-6">
            <h2 id={titleId} className="text-lg font-bold">
              {title}
            </h2>
            <button
              type="button"
              onClick={onClose}
              className={handbookControl}
              aria-label={t('handbook.close')}
            >
              <X size={18} />
            </button>
          </header>
          {saveFailed && (
            <p
              role="alert"
              className="border-b border-warning/30 bg-warning/10 px-6 py-2 text-sm text-text-primary"
            >
              {t('common.workbenchSaveFailed')}
            </p>
          )}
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
    <button
      ref={back}
      type="button"
      className={clsx(handbookControl, 'mb-4 inline-flex items-center gap-2')}
      onClick={onBack}
    >
      <ArrowLeft size={16} /> {t('handbook.back')}
    </button>
  );
}

export function HandbookSearch({
  value,
  onChange,
}: {
  value: string;
  onChange: (query: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <input
      type="search"
      aria-label={t('handbook.search')}
      placeholder={t('handbook.search')}
      className={clsx(
        handbookControl,
        'min-w-0 flex-1 placeholder:text-text-secondary placeholder:opacity-100',
      )}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

export function HandbookChoice<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: ReadonlyArray<{ id: T; label: string }>;
  onChange: (value: T) => void;
  label: string;
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1.5">
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          aria-pressed={option.id === value}
          onClick={() => onChange(option.id)}
          className={clsx(handbookControl, option.id === value && handbookSelected)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function HandbookLayoutToggle({
  value,
  onChange,
}: {
  value: HandbookLayout;
  onChange: (layout: HandbookLayout) => void;
}) {
  const { t } = useTranslation();
  return (
    <div role="group" aria-label={t('handbook.layout')} className="inline-flex gap-1.5">
      {(
        [
          ['grid', Grid2X2],
          ['list', List],
        ] as const
      ).map(([mode, Icon]) => (
        <button
          key={mode}
          type="button"
          aria-label={t(`handbook.${mode}`)}
          aria-pressed={value === mode}
          className={clsx(handbookControl, value === mode && handbookSelected)}
          onClick={() => onChange(mode)}
        >
          <Icon size={16} />
        </button>
      ))}
    </div>
  );
}

export function HandbookMark({
  checked,
  label,
  onToggle,
}: {
  checked: boolean;
  label: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={checked}
      onClick={onToggle}
      title={label}
      aria-label={label}
      className={clsx(
        'grid h-8 w-8 shrink-0 place-items-center rounded-full border bg-bg-elevated hover:border-accent transition-colors',
        checked ? 'border-success text-success bg-success/10' : 'border-border text-text-secondary',
      )}
    >
      <Check size={16} />
    </button>
  );
}

export function HandbookCard({
  name,
  icon,
  subtitle,
  badge,
  layout = 'grid',
  onOpen,
  mark,
}: {
  name: string;
  icon: string;
  subtitle?: ReactNode;
  badge?: ReactNode;
  layout?: HandbookLayout;
  onOpen: () => void;
  mark?: { checked: boolean; label: string; onToggle: () => void };
}) {
  return (
    <article className="relative min-w-0 rounded-[8px] border border-border bg-bg-elevated hover:border-border-strong transition-colors">
      <button
        type="button"
        onClick={onOpen}
        className={clsx(
          'flex min-h-24 w-full min-w-0 gap-2.5 rounded-[8px] p-3',
          layout === 'grid'
            ? 'flex-col items-center pt-10 text-center'
            : 'items-center pr-12 text-left',
        )}
      >
        <HandbookItemIcon name={icon} size={layout === 'grid' ? 60 : 38} rounded />
        <span className="flex min-w-0 flex-col gap-1">
          {badge && (
            <span
              className={clsx(
                'inline-flex items-center rounded-[4px] border border-accent/40 bg-bg-panel px-1.5 py-0.5 text-[12px] font-medium text-text-primary w-fit',
                layout === 'grid' && 'absolute left-2.5 top-2.5',
              )}
            >
              {badge}
            </span>
          )}
          <span className="break-words text-sm font-semibold text-text-primary">{name}</span>
          {subtitle && (
            <span className="break-words text-xs text-text-secondary">{subtitle}</span>
          )}
        </span>
      </button>
      {mark && (
        <div className="absolute right-2 top-2">
          <HandbookMark {...mark} />
        </div>
      )}
    </article>
  );
}

export function HandbookSection({
  title,
  children,
  id,
}: {
  title: string;
  children: ReactNode;
  id?: string;
}) {
  return (
    <section
      id={id}
      className="min-w-0 space-y-3 rounded-[8px] border border-border bg-bg-elevated p-4"
    >
      <h3 className="text-sm font-semibold text-text-primary">{title}</h3>
      {children}
    </section>
  );
}

export function HandbookHero({
  name,
  icon,
  caption,
  tone = 'accent',
  children,
}: {
  name: string;
  icon: string;
  caption?: string;
  tone?: 'accent' | 'success' | 'warning';
  children?: ReactNode;
}) {
  return (
    <section
      className={clsx(
        'flex flex-wrap items-center gap-4 rounded-[8px] border border-border bg-bg-elevated p-4',
        {
          accent: 'border-border',
          success: 'border-success/35',
          warning: 'border-warning/35',
        }[tone],
      )}
    >
      <HandbookItemIcon name={icon} size={80} rounded />
      <div className="min-w-0 flex-1 space-y-2">
        <h3 className="break-words text-xl font-bold text-text-primary">{name}</h3>
        {caption && <p className="text-xs text-text-secondary">{caption}</p>}
        {children}
      </div>
    </section>
  );
}

export function HandbookLink({
  icon,
  children,
  onClick,
  active = false,
}: {
  icon?: string;
  children: ReactNode;
  onClick?: () => void;
  active?: boolean;
}) {
  const content = (
    <>
      {icon && <HandbookItemIcon name={icon} size={28} />}
      <span className="min-w-0">{children}</span>
    </>
  );
  const className = clsx(
    handbookControl,
    'inline-flex min-w-0 max-w-full items-center gap-2 [overflow-wrap:anywhere] text-left',
    active && 'border-accent bg-[var(--mp-accent-soft)]',
  );
  return onClick ? (
    <button type="button" className={className} onClick={onClick}>
      {content}
    </button>
  ) : (
    <span className={className}>{content}</span>
  );
}
