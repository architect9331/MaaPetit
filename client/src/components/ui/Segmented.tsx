import { useRef, type KeyboardEvent, type ComponentPropsWithoutRef, type ReactNode } from 'react';
import { findNextEnabledOptionIndex } from './SelectDropdown';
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
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const selected = options.findIndex(option => !option.disabled && option.value === value);
  const tabStop = selected >= 0 ? selected : options.findIndex(option => !option.disabled);

  function navigate(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
    const { key } = event;
    if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(key)) return;
    event.preventDefault();
    const step = key === 'ArrowLeft' || key === 'End' ? -1 : 1;
    const start = key === 'Home' ? 0 : key === 'End' ? options.length - 1 : index + step;
    const next = findNextEnabledOptionIndex(options, start, step);
    if (next < 0) return;
    buttons.current[next]?.focus();
    if (options[next].value !== value) onChange(options[next].value);
  }

  return (
    <div
      ref={containerRef}
      role={isTabs ? 'tablist' : 'group'}
      aria-label={ariaLabel}
      className={clsx(
        'mp-segmented',
        size === 'md' && 'mp-segmented-md',
        'mp-has-selection-indicator',
        className,
      )}
    >
      <SelectionIndicator
        containerRef={containerRef}
        activeKey={value}
        variant="segmented"
      />
      {options.map((option, index) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            ref={node => { buttons.current[index] = node; }}
            tabIndex={isTabs ? (index === tabStop ? 0 : -1) : undefined}
            onKeyDown={isTabs ? event => navigate(event, index) : undefined}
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
              size === 'sm' ? '!px-2.5 !text-xs' : '!px-3 !text-reading',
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
