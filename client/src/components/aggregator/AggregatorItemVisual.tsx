import { thumbnailProps } from '@/components/ui/thumbnail';
import { useState } from 'react';
import { Package } from 'lucide-react';
import type { AggregatorItemIcon } from './aggregatorIcons';
import { aggregatorIconFallback } from './aggregatorIcons';
import { marketItemName } from './aggregatorLocale';

// WebView may need native IPC after the HTTP icon fails. Reuse only successfully
// decoded fallbacks on remount, and bound the retained data URLs.
const fallbackSources = new Map<string, string>();
const maxSourceLength = 8 * 1024 * 1024;
let retainedLength = 0;

function rememberFallback(url: string, source: string) {
  if (fallbackSources.has(url) || source.length > maxSourceLength) return;
  for (const [key, value] of fallbackSources) {
    if (fallbackSources.size < 256 && retainedLength + source.length <= maxSourceLength) break;
    fallbackSources.delete(key);
    retainedLength -= value.length;
  }
  fallbackSources.set(url, source);
  retainedLength += source.length;
}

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

  const size =
    variant === 'compact'
      ? 'size-9 p-0.5 rounded-md grid grid-cols-[repeat(auto-fit,minmax(13px,1fr))] auto-rows-fr [&>:only-child]:col-span-full [&>*]:size-full'
      : variant === 'list'
      ? 'size-[50px] rounded-md p-[3px] ' + (count === 1
        ? 'flex items-center justify-center'
        : 'grid grid-cols-2 items-center justify-items-center gap-0.5' + (count > 2 ? ' grid-rows-2' : ''))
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
        const cached = fallbackSources.get(icon.url);
        return (
        <img
          {...thumbnailProps}
          key={icon.url}
          src={cached ?? icon.url}
          onLoad={event => {
            thumbnailProps.onLoad(event);
            const image = event.currentTarget;
            if (image.dataset.fallbackAttempted) rememberFallback(icon.url, image.src);
          }}
          alt={displayLabel}
          data-mp-tooltip={displayLabel}
          loading={cached ? "eager" : "lazy"}
          decoding={cached ? "auto" : "async"}
          referrerPolicy="no-referrer"
          className={`object-contain min-w-0 min-h-0 mp-sprite-shadow ${
            variant === 'list'
              ? count === 1
                ? 'w-full h-full'
                : count === 2
                  ? 'size-5'
                  : `size-[19px] ${count === 3 && index === 2 ? 'col-span-2 justify-self-center' : ''}`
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
            if (cached || image.dataset?.fallbackAttempted) {
              hide();
              return;
            }
            if (image.dataset) image.dataset.fallbackAttempted = 'true';
            try {
              const source = await aggregatorIconFallback(icon);
              if (image.isConnected) image.src = source;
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
              ? 'size-[19px] text-micro'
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
