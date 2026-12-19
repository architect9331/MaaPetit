import { createPortal } from 'react-dom';
import { tooltipSurface } from '@/utils/textTooltip';
import { useEffect, useState, type ComponentPropsWithoutRef, type CSSProperties } from 'react';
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
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const [dragging, setDragging] = useState(false);
  const show = (input: HTMLInputElement) => setAnchor(input.getBoundingClientRect());
  useEffect(() => {
    if (!anchor || dragging) return;
    const hide = () => setAnchor(null);
    window.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);
    return () => {
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('resize', hide);
    };
  }, [anchor, dragging]);

  // The native thumb travels between its two inset centres (16px diameter).
  const x = anchor && anchor.left + 8 + fraction * (anchor.width - 16);
  return <>
    <input
      onPointerEnter={event => show(event.currentTarget)}
      onPointerLeave={() => { if (!dragging) setAnchor(null); }}
      onPointerDown={event => {
        if (event.button !== 0 || !event.isPrimary) return;
        show(event.currentTarget);
        event.currentTarget.setPointerCapture(event.pointerId);
        setDragging(true);
        pointerEvents.onPointerDown?.(event);
      }}
      onPointerUp={pointerEvents.onPointerUp}
      onLostPointerCapture={event => {
        setDragging(false);
        setAnchor(null);
        pointerEvents.onLostPointerCapture?.(event);
      }}
      onFocus={event => { if (event.currentTarget.matches(':focus-visible')) show(event.currentTarget); }}
      onKeyDown={event => {
        if (event.key === 'Escape') setAnchor(null);
        else if (!dragging) show(event.currentTarget);
      }}
      onBlur={() => setAnchor(null)}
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
    {!disabled && anchor && createPortal(
      <span
        aria-hidden
        className={clsx(tooltipSurface, 'fixed pointer-events-none tabular-nums')}
        style={{
          left: 'clamp(36px, ' + x + 'px, 100vw - 36px)',
          top: anchor.top >= 48 ? anchor.top - 8 : anchor.bottom + 8,
          transform: anchor.top >= 48 ? 'translate(-50%, -100%)' : 'translateX(-50%)',
        }}
      >
        {value}{percent && '%'}
      </span>,
      document.body,
    )}
  </>;
}
