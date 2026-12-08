import { useState } from 'react';
import { Package } from 'lucide-react';
import type { AggregatorItemIcon } from './aggregatorIcons';
import { aggregatorIconFallback } from './aggregatorIcons';

export function getItemVisualLayout(icons: readonly AggregatorItemIcon[], variant: 'card' | 'list') {
  const count = icons.length;
  const maximum = variant === 'list' ? 3 : count > 4 ? 3 : 4;
  return { shown: icons.slice(0, maximum), remaining: Math.max(0, count - maximum) };
}

export function AggregatorItemVisual({
  icons,
  variant = 'card',
}: {
  icons: readonly AggregatorItemIcon[];
  variant?: 'card' | 'list';
}) {
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const available = icons.filter((icon) => !failed.has(icon.url));

  if (!available.length) {
    if (variant === 'card') {
      return (
        <div
          data-item-visual="card"
          data-item-visual-empty="true"
          aria-hidden="true"
          className="shrink-0 w-[72px] h-[72px] rounded-xl border border-dashed border-border/80 bg-bg-panel/45 flex items-center justify-center text-text-muted/50"
        >
          <Package className="w-5 h-5" strokeWidth={1.5} />
        </div>
      );
    }
    return null;
  }

  const { shown, remaining } = getItemVisualLayout(available, variant);
  const count = available.length;
  const title = available.map((icon) => icon.label).join('、');

  const size =
    variant === 'list'
      ? count === 1
        ? 'w-[44px] h-[36px] flex items-center justify-center'
        : 'relative w-[44px] h-[36px]'
      : count === 1
        ? 'w-[72px] h-[72px] p-1.5 flex items-center justify-center'
        : count === 2
          ? 'w-[72px] h-[72px] p-1 grid grid-cols-2 items-center gap-1'
          : 'w-[72px] h-[72px] p-1 grid grid-cols-2 grid-rows-2 gap-1';

  const getListOverlapClass = (index: number) => {
    if (count === 1) return 'w-9 h-9';
    if (shown.length === 2) {
      return `absolute top-1 w-7 h-7 rounded-md bg-bg-elevated/95 ring-1 ring-border/70 ${
        index === 0 ? 'left-0 z-[1]' : 'right-0 z-[2]'
      }`;
    }
    const leftOffset = index === 0 ? 'left-0 z-[1]' : index === 1 ? 'left-[10px] z-[2]' : 'left-[20px] z-[3]';
    return `absolute top-1.5 w-6 h-6 rounded-md bg-bg-elevated/95 ring-1 ring-border/70 ${leftOffset}`;
  };

  return (
    <div
      data-item-visual={variant}
      title={title}
      className={`shrink-0 ${size} ${
        variant === 'card'
          ? 'rounded-xl border border-border/70 bg-bg-panel/60 overflow-hidden'
          : ''
      }`}
    >
      {shown.map((icon, index) => (
        <img
          key={icon.url}
          src={icon.url}
          alt={icon.label}
          title={icon.label}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          className={`object-contain min-w-0 min-h-0 mp-sprite-shadow ${
            variant === 'list'
              ? getListOverlapClass(index)
              : `w-full h-full ${count === 3 && index === 2 ? '!w-[30px] col-span-2 justify-self-center' : ''}`
          }`}
          onError={async (event) => {
            const image = event.currentTarget;
            const hide = () => {
              image.hidden = true;
              setFailed((previous) => new Set([...previous, icon.url]));
            };
            if (image.dataset?.fallbackAttempted) {
              hide();
              return;
            }
            if (image.dataset) image.dataset.fallbackAttempted = 'true';
            try {
              const source = await aggregatorIconFallback(icon);
              if (image.isConnected) image.src = source;
              else hide();
            } catch {
              hide();
            }
          }}
        />
      ))}
      {remaining > 0 && (
        <span
          className={`flex items-center justify-center font-semibold tabular-nums ${
            variant === 'list'
              ? 'absolute -right-1 -bottom-0.5 z-[4] min-w-[18px] h-4 px-1 rounded-full border border-border bg-bg-elevated text-[10px] leading-none text-text-primary shadow-xs'
              : 'w-full h-full rounded-md text-xs text-text-secondary bg-bg-tertiary'
          }`}
          title={title}
        >
          +{remaining}
        </span>
      )}
    </div>
  );
}
