import type { MouseEvent } from 'react';
import { Check, CircleDot, Minus } from 'lucide-react';
import clsx from 'clsx';

export type TaskCheckboxState = 'off' | 'on' | 'once';

export function getTaskCheckboxState(enabled: boolean, runOnce: boolean): TaskCheckboxState {
  if (runOnce) return 'once';
  if (enabled) return 'on';
  return 'off';
}

export function CheckboxMark({ state }: { state: TaskCheckboxState | 'mixed' }) {
  return (
    <span
      className={clsx(
        'w-4 h-4 rounded-sm border flex items-center justify-center flex-shrink-0 transition-colors',
        state === 'off' && 'border-border-strong bg-bg-primary hover:border-accent/60',
        (state === 'on' || state === 'mixed') && 'mp-checkbox-checked',
        state === 'once' && 'border-accent bg-accent/15 text-accent hover:bg-accent/25',
      )}
    >
      {state === 'on' && <Check className="w-3 h-3" strokeWidth={3} />}
      {state === 'mixed' && <Minus className="w-3 h-3" strokeWidth={3} />}
      {state === 'once' && <CircleDot className="w-3 h-3" />}
    </span>
  );
}

interface TriStateCheckboxProps {
  state: TaskCheckboxState;
  disabled?: boolean;
  title?: string;
  ariaLabel?: string;
  onClick: () => void;
  onToggleOnce?: () => void;
  onContextMenu?: (e: MouseEvent) => void;
}

export function TriStateCheckbox({
  state,
  disabled,
  title,
  ariaLabel,
  onClick,
  onToggleOnce,
  onContextMenu,
}: TriStateCheckboxProps) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-label={ariaLabel ?? title}
      aria-keyshortcuts={onToggleOnce ? 'Shift+Space' : undefined}
      onKeyDown={(event) => {
        if (!onToggleOnce || !event.shiftKey || event.key !== ' ') return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) onToggleOnce();
      }}
      aria-checked={state === 'on' ? true : state === 'once' ? 'mixed' : false}
      disabled={disabled}
      data-mp-tooltip={title}
      onClick={(e) => {
        e.stopPropagation();
        if (!disabled) onClick();
      }}
      onContextMenu={onContextMenu}
      className={clsx('-m-1 p-1 shrink-0', disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer')}
    >
      <CheckboxMark state={state} />
    </button>
  );
}
