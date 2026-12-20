import { thumbnailProps } from '@/components/ui/thumbnail';
import { useState } from 'react';
import { Package } from 'lucide-react';
import type { AggregatorItemIcon } from './aggregatorIcons';
import { aggregatorIconFallback } from './aggregatorIcons';
import { marketItemName } from './aggregatorLocale';

type ItemVisualVariant = 'card' | 'list' | 'inline' | 'compact';

export function getItemVisualLayout(icons: readonly AggregatorItemIcon[], _variant: ItemVisualVariant) {
  const count = icons.length;
  const maximum = count > 4 ? 3 : 4;
  return { shown: icons.slice(0, maximum), remaining: Math.max(0, count - maximum) };
}

export function AggregatorItemVisual({
  icons,
  variant = 'card',
  language = 'zh-CN',
}: {
  icons: readonly AggregatorItemIcon[];
  variant?: ItemVisualVariant;
  language?: string;
}) {
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const available = icons.filter((icon) => !failed.has(icon.url));

  if (variant === 'compact' && !available.length) {
    return <div aria-hidden className="size-9 shrink-0 flex items-center justify-center text-text-muted"><Package size={18} /></div>;
  }

  if (!available.length) {
    if (variant === 'card') {
      return (
        <div
          data-item-visual="card"
          data-item-visual-empty="true"
          aria-hidden="true"
          className="hidden sm:flex shrink-0 w-[72px] h-[72px] rounded-panel border border-dashed border-border/80 bg-bg-canvas items-center justify-center text-text-muted/50"
        >
          <Package className="w-5 h-5" strokeWidth={1.5} />
        </div>
      );
    }
    return null;
  }

  const { shown, remaining } = getItemVisualLayout(available, variant);
  const count = available.length;
  const sep = language.toLowerCase().startsWith('zh') ? '、' : ', ';
  const localLabel = (label: string) => marketItemName(label, language);
  const title = available.map((icon) => localLabel(icon.label)).join(sep);

  // Artideck spec sizing: 72×72 box for cards; 50/54/58px container-responsive box for list rows
  const size =
    variant === 'compact'
      ? 'size-9 p-0.5 rounded-md grid grid-cols-[repeat(auto-fit,minmax(13px,1fr))] auto-rows-fr [&>:only-child]:col-span-full [&>*]:size-full'
      : variant === 'list'
      ? count === 1
        ? 'w-[50px] h-[50px] @[1120px]:w-[54px] @[1120px]:h-[54px] @[1400px]:w-[58px] @[1400px]:h-[58px] rounded-md p-[3px] flex items-center justify-center'
        : count === 2
          ? 'w-[50px] h-[50px] @[1120px]:w-[54px] @[1120px]:h-[54px] @[1400px]:w-[58px] @[1400px]:h-[58px] rounded-md p-[3px] grid grid-cols-2 items-center justify-items-center gap-0.5'
          : 'w-[50px] h-[50px] @[1120px]:w-[54px] @[1120px]:h-[54px] @[1400px]:w-[58px] @[1400px]:h-[58px] rounded-md p-[3px] grid grid-cols-2 grid-rows-2 items-center justify-items-center gap-0.5'
      : count === 1
        ? 'w-[72px] h-[72px] rounded-panel p-1 flex items-center justify-center'
        : count === 2
          ? 'w-[72px] h-[72px] rounded-panel p-1 grid grid-cols-2 items-center justify-items-center gap-1'
          : 'w-[72px] h-[72px] rounded-panel p-1 grid grid-cols-2 grid-rows-2 items-center justify-items-center gap-1';

  return (
    <div
      data-item-visual={variant}
      data-mp-tooltip={title}
      className={variant === 'inline' ? 'shrink-0 size-5' : `shrink-0 ${size} border border-border bg-bg-canvas overflow-hidden`}
    >
      {shown.map((icon, index) => {
        const displayLabel = localLabel(icon.label);
        return (
        <img
          {...thumbnailProps}
          key={icon.url}
          src={icon.url}
          alt={displayLabel}
          data-mp-tooltip={displayLabel}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          className={`object-contain min-w-0 min-h-0 mp-sprite-shadow ${
            variant === 'list'
              ? count === 1
                ? 'w-full h-full'
                : count === 2
                  ? 'w-5 h-5 @[1120px]:w-[22px] @[1120px]:h-[22px] @[1400px]:w-6 @[1400px]:h-6'
                  : `w-[19px] h-[19px] @[1120px]:w-5 @[1120px]:h-5 @[1400px]:w-[22px] @[1400px]:h-[22px] ${count === 3 && index === 2 ? 'col-span-2 justify-self-center' : ''}`
              : count === 1
                ? 'w-full h-full'
                : `w-7 h-7 ${count === 3 && index === 2 ? 'col-span-2 justify-self-center' : ''}`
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
        );
      })}
      {remaining > 0 && (
        <span
          className={`flex items-center justify-center font-semibold tabular-nums rounded-xs bg-bg-panel border border-border text-text-secondary leading-none ${
            variant === 'list'
              ? 'w-[19px] h-[19px] @[1120px]:w-5 @[1120px]:h-5 @[1400px]:w-[22px] @[1400px]:h-[22px] text-micro @[1400px]:text-caption'
              : 'w-7 h-7 text-caption'
          }`}
          data-mp-tooltip={title}
        >
          +{remaining}
        </span>
      )}
    </div>
  );
}
