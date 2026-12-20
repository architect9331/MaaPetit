import { memo, useEffect, useRef, useState } from 'react';
import clsx from 'clsx';

export interface NumberRollerProps {
  /** Formatted numeric display text, e.g. "128", "46.5", "14,820", "—" */
  value: string;
  className?: string;
}

// One text run per reel. Preserve the ten line boxes and the existing motion curve.
const DIGITS = '0\n1\n2\n3\n4\n5\n6\n7\n8\n9';

/**
 * 苹果灵动岛风格数字上下滚动翻页器（Odometer / Slot-Roll）。
 * 仅对数字位做垂直弹性位移动画，分隔符与小数点保持静止，避免数字变化时整体抖动。
 */
export const NumberRoller = memo(function NumberRoller({ value, className }: NumberRollerProps) {
  const prevValueRef = useRef(value);
  const [flash, setFlash] = useState(false);

  useEffect(() => {
    if (prevValueRef.current !== value) {
      prevValueRef.current = value;
      setFlash(true);
      const timer = window.setTimeout(() => setFlash(false), 520);
      return () => window.clearTimeout(timer);
    }
    return undefined;
  }, [value]);

  const chars = Array.from(value);

  return (
    <span
      className={clsx(
        'inline-flex items-baseline tabular-nums leading-[1.22] transition-[filter] duration-300 motion-reduce:transition-none',
        flash && 'brightness-125',
        className,
      )}
      aria-label={value}
    >
      {chars.map((ch, idx) => {
        // Key from right-to-left so adding a leading digit (99 -> 100) keeps existing columns aligned
        const slotKey = `pos-${chars.length - idx}`;
        const digit = ch >= '0' && ch <= '9' ? Number(ch) : -1;

        if (digit < 0) {
          return (
            <span key={`${slotKey}-sep-${ch}`} aria-hidden="true" className="inline-block">
              {ch}
            </span>
          );
        }

        return (
          <span
            key={slotKey}
            aria-hidden="true"
            className="relative inline-block h-[1.22em] w-[0.64em] overflow-hidden align-bottom"
          >
            <span
              className="block will-change-transform whitespace-pre text-center leading-[1.22] transition-transform duration-500 ease-[cubic-bezier(0.22,1.18,0.36,1)]"
              style={{ transform: `translateY(-${digit * 10}%)` }}
            >
              {DIGITS}
            </span>
          </span>
        );
      })}
    </span>
  );
});
