import type { ComponentPropsWithoutRef } from 'react';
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
      className={clsx('min-w-0 h-5 cursor-pointer accent-cta-bg disabled:cursor-not-allowed', className)}
    />
  );
}
