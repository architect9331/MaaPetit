import { useState } from 'react';
import clsx from 'clsx';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { UNLIMITED } from '@/records/cookingPlan';

/** 输入框里填的：个数；-1 表示无限（inf、-1 或 ∞）；还没输完或认不出时是 null */
export function parseCookingCount(text: string): number | null {
  const plain = text.normalize('NFKC').replace(/\s/g, '').toLowerCase();
  if (/^∞+$|(?:[-−]1|inf)$/.test(plain)) return UNLIMITED;
  const digits = plain.replace(/∞/g, ''); // 在 ∞ 旁边直接输入个数
  return /^\d+$/.test(digits) ? Number(digits) : null;
}

/**
 * 份数和保留数量共用的输入框。填 inf、-1 或从 0 向下调一格，显示成 ∞。
 * 没输完的（例如只有一个负号）先留在框里，离开时恢复原值；输入法还在选字时不处理。
 */
export function CookingCountInput({ value, max, recipe, over, disabled, onChange, label, tooltip }: {
  value: number;
  max: number;
  recipe?: string;
  over?: boolean;
  disabled: boolean;
  onChange: (count: number) => void;
  label: string;
  tooltip?: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const display = value === UNLIMITED ? '∞' : String(value);
  const read = (text: string, composing: boolean) => {
    const count = parseCookingCount(text);
    if (composing || count === null) {
      setDraft(text);
      return;
    }
    setDraft(null);
    onChange(Math.min(max, count));
  };
  const step = (delta: number) => {
    setDraft(null);
    onChange(Math.max(UNLIMITED, Math.min(max, value + delta)));
  };
  return (
    <span className="relative inline-flex w-[76px]">
      <input
        type="text"
        role="spinbutton"
        autoComplete="off"
        spellCheck={false}
        value={draft ?? display}
        disabled={disabled}
        onChange={(event) => read(event.target.value, (event.nativeEvent as InputEvent).isComposing)}
        onCompositionEnd={(event) => read(event.currentTarget.value, false)}
        onBlur={() => setDraft(null)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
          event.preventDefault();
          step(event.key === 'ArrowUp' ? 1 : -1);
        }}
        className={clsx('mp-input mp-control-xs w-full !pr-6 text-right tabular-nums', over && 'border-error text-error')}
        data-autocook-portions={recipe}
        aria-label={label}
        aria-valuemin={UNLIMITED}
        aria-valuemax={max}
        aria-valuenow={value}
        aria-valuetext={display}
        aria-invalid={over || undefined}
        data-mp-tooltip={tooltip}
      />
      <span className="absolute inset-y-px right-px flex w-5 flex-col overflow-hidden rounded-r-sm">
        {[1, -1].map((delta) => (
          <button key={delta} type="button" tabIndex={-1}
            aria-label={label + (delta > 0 ? ' +1' : ' −1')}
            disabled={disabled || (delta > 0 ? value >= max : value === UNLIMITED)}
            className="flex min-h-0 flex-1 items-center justify-center text-text-muted hover:bg-bg-hover disabled:opacity-30"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => step(delta)}
          >
            {delta > 0 ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
          </button>
        ))}
      </span>
    </span>
  );
}
