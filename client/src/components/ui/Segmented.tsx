import { useRef, type ComponentPropsWithoutRef, type ReactNode } from 'react';
import clsx from 'clsx';
import { SelectionIndicator } from './SelectionIndicator';

type SegmentedButtonProps = Omit<ComponentPropsWithoutRef<'button'>, 'type' | 'aria-pressed'> & {
  active: boolean;
};

export function SegmentedButton({ active, className, ...props }: SegmentedButtonProps) {
  return (
    <button
      {...props}
      type="button"
      aria-pressed={active}
      className={clsx(
        'mp-segmented-item',
        active && 'is-active',
        className,
      )}
    />
  );
}

export interface SegmentedOption<T extends string> {
  value: T;
  label: ReactNode;
  count?: number | string;
  disabled?: boolean;
  title?: string;
  ariaLabel?: string;
}

export interface SegmentedProps<T extends string> {
  options: readonly SegmentedOption<T>[];
  value: T;
  onChange: (value: T) => void;
  ariaLabel?: string;
  size?: 'sm' | 'md';
  /** Use tabs for view switches; use toggle buttons for filters and option choices. */
  semantic?: 'tabs' | 'toggle';
  className?: string;
}

export function Segmented<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  size = 'md',
  semantic = 'tabs',
  className,
}: SegmentedProps<T>) {
  const containerRef = useRef<HTMLDivElement>(null);
  const isTabs = semantic === 'tabs';
  return (
    <div
      ref={containerRef}
      role={isTabs ? 'tablist' : 'group'}
      aria-label={ariaLabel}
      className={clsx(
        'mp-segmented',
        'mp-has-selection-indicator',
        className,
      )}
    >
      <SelectionIndicator
        containerRef={containerRef}
        activeKey={value}
        variant="segmented"
      />
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role={isTabs ? 'tab' : undefined}
            aria-selected={isTabs ? active : undefined}
            aria-pressed={isTabs ? undefined : active}
            aria-label={option.ariaLabel}
            disabled={option.disabled}
            data-mp-tooltip={option.title}
            data-selection-key={option.value}
            onClick={() => {
              if (!option.disabled && !active) onChange(option.value);
            }}
            className={clsx(
              'mp-seg-item relative z-[1]',
              size === 'sm' ? '!h-6 !px-2.5 !text-xs' : '!h-7 !px-3 !text-reading',
              active && 'active is-active text-text-primary',
              option.disabled && 'opacity-45 cursor-not-allowed',
            )}
          >
            <span className="inline-flex items-center gap-1">{option.label}</span>
            {option.count !== undefined && (
              <span className="text-xs font-medium tabular-nums text-text-muted">
                {option.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
