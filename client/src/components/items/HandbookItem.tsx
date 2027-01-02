/** How the handbooks show one item: as a card in a list, at the head of its own page, and as a link to it */
import type { ReactNode } from 'react';
import clsx from 'clsx';
import { handbookControl, handbookSelected, type HandbookLayout } from '@/components/ui/HandbookUI';
import { CollectIcon } from './CollectIcon';
import { HandbookItemIcon } from './HandbookItemIcon';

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
  mark?: { checked: boolean | null; label: string; onToggle: () => void };
}) {
  const iconBox = clsx(
    'shrink-0 grid place-items-center rounded-md bg-bg-panel border border-border/60 overflow-hidden',
    layout === 'grid' ? 'w-12 h-12' : 'w-10 h-10',
  );
  const iconImage = <HandbookItemIcon name={icon} size={layout === 'grid' ? 42 : 34} rounded />;
  return (
    <article className="relative min-w-0 mp-surface hover:border-border-strong transition-colors flex items-center">
      {/* 有收集状态的卡片：图标亮着是已收集，点图标切换 */}
      {mark && (
        <CollectIcon {...mark} className={clsx(iconBox, 'ml-3.5')}>
          {iconImage}
        </CollectIcon>
      )}
      <button
        type="button"
        onClick={onOpen}
        className={clsx(
          'flex w-full min-w-0 items-center gap-3 rounded-md text-left',
          layout === 'grid' ? 'p-3.5' : 'px-3.5 py-2.5',
          mark && '!pl-3',
        )}
      >
        {!mark && <span className={iconBox}>{iconImage}</span>}
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="flex flex-wrap items-center gap-1.5 min-w-0">
            <span className="break-words text-sm font-semibold text-text-primary leading-5">
              {name}
            </span>
            {badge && (
              <span className="mp-pill mp-pill-neutral border-accent/35 text-text-primary">
                {badge}
              </span>
            )}
          </span>
          {subtitle && (
            <span className="break-words text-xs text-text-secondary leading-4">{subtitle}</span>
          )}
        </span>
      </button>
    </article>
  );
}

export function HandbookHero({
  name,
  icon,
  thumb,
  caption,
  tone = 'accent',
  children,
}: {
  /** 外面的窗口标题已经写了名字时不传 */
  name?: string;
  icon: string;
  /** 代替圆形图标 */
  thumb?: ReactNode;
  caption?: string;
  tone?: 'accent' | 'success' | 'warning';
  children?: ReactNode;
}) {
  return (
    <section
      className={clsx(
        'flex flex-wrap items-center gap-4 mp-surface p-4',
        {
          accent: 'border-border',
          success: 'border-success/35',
          warning: 'border-warning/35',
        }[tone],
      )}
    >
      {thumb ?? <HandbookItemIcon name={icon} size={80} rounded />}
      <div className="min-w-0 flex-1 space-y-2">
        {name && <h3 className="break-words text-xl font-bold text-text-primary">{name}</h3>}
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
      <span className="min-w-0 leading-snug">{children}</span>
    </>
  );
  const className = clsx(
    handbookControl,
    'mp-btn-wrap h-auto min-h-[var(--mp-control-sm)] whitespace-normal inline-flex min-w-0 max-w-full items-center gap-2 [overflow-wrap:anywhere] text-left',
    active && handbookSelected,
  );
  return onClick ? (
    <button type="button" className={className} onClick={onClick}>
      {content}
    </button>
  ) : (
    <span className={className}>{content}</span>
  );
}
