import type { ComponentPropsWithoutRef, CSSProperties } from 'react';
import clsx from 'clsx';

type SliderPointerEvents = Pick<ComponentPropsWithoutRef<'input'>,
  'onPointerDown' | 'onPointerUp' | 'onLostPointerCapture'
>;

type SliderProps = SliderPointerEvents & ({ id: string; label?: never } | { id?: never; label: string }) & {
  min: number;
  max: number;
  step: number;
  value: number;
  percent?: boolean;
  disabled?: boolean;
  className?: string;
  onChange: (value: number) => void;
};

export function Slider({
  id, label, min, max, step, value, percent, disabled, className, onChange, ...pointerEvents
}: SliderProps) {
  const fraction = max > min ? Math.max(0, Math.min(1, (value - min) / (max - min))) : 0;
  return (
    <input
      {...pointerEvents}
      type="range"
      id={id}
      aria-label={label}
      aria-valuetext={percent ? `${value}%` : undefined}
      min={min}
      max={max}
      step={step}
      value={value}
      disabled={disabled}
      onChange={event => onChange(event.currentTarget.valueAsNumber)}
      style={{ '--mp-slider-fill': `${fraction * 100}%` } as CSSProperties}
      className={clsx('mp-slider min-w-0 h-5 cursor-pointer disabled:cursor-not-allowed', className)}
    />
  );
}
