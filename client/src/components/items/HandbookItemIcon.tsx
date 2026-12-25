import { thumbnailProps } from '@/components/ui/thumbnail';
import { useState, type ReactNode } from 'react';
import { ImageOff } from 'lucide-react';
import clsx from 'clsx';
import { tryIconFallback, type AggregatorItemIcon } from '@/components/aggregator/aggregatorIcons';
import { resolveHandbookIcon } from '@/catalog/handbookIcons';

interface HandbookItemIconProps {
  name: string;
  label?: string;
  size?: number;
  rounded?: boolean;
  className?: string;
  fallbackIcon?: ReactNode;
}

function IconImage({ icon, placeholder, size }: {
  icon: AggregatorItemIcon;
  placeholder: ReactNode;
  size: number;
}) {
  const [failed, setFailed] = useState(false);
  if (failed) return placeholder;
  return (
    <img
      {...thumbnailProps}
      src={icon.url} alt="" width={size} height={size} loading="lazy" decoding="async"
      referrerPolicy="no-referrer" className="h-full w-full object-contain"
      onError={({ currentTarget }) => {
        if (!tryIconFallback(currentTarget, icon)) setFailed(true);
      }}
    />
  );
}

export function HandbookItemIcon({ name, label, size = 48, rounded = false, className, fallbackIcon }: HandbookItemIconProps) {
  const icon = resolveHandbookIcon(name);
  const placeholder = fallbackIcon ?? (
    <ImageOff className="h-2/5 w-2/5 opacity-70" strokeWidth={1.75} />
  );
  return (
    <span
      role={label ? 'img' : undefined}
      aria-hidden={label ? undefined : true}
      aria-label={label}
      data-mp-tooltip={label}
      style={{ width: size, height: size }}
      className={clsx(
        'inline-flex shrink-0 items-center justify-center overflow-hidden bg-bg-tertiary p-0.5 font-semibold text-text-secondary',
        rounded ? 'rounded-full' : 'rounded-lg',
        label && '[&>*]:pointer-events-none',
        className,
      )}
    >
      {icon ? <IconImage key={icon.url} icon={icon} size={size} placeholder={placeholder} /> : placeholder}
    </span>
  );
}
