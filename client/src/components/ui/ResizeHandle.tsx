import { useEffect, useRef, type PointerEvent } from 'react';

interface ResizeHandleProps {
  orientation: 'vertical' | 'horizontal';
  label: string;
  hint: string;
  value: number;
  min: number;
  max: number;
  defaultValue: number;
  onChange: (value: number, commit: boolean) => void;
}

/** The queue grows to the right, the bottom drawer grows upwards. */
export function ResizeHandle({
  orientation, label, hint, value, min, max, defaultValue, onChange,
}: ResizeHandleProps) {
  const vertical = orientation === 'vertical';
  const drag = useRef<{ id: number; origin: number; size: number } | null>(null);
  const coordinate = (event: PointerEvent) => vertical ? event.clientX : -event.clientY;
  const clamp = (size: number) => Math.max(min, Math.min(max, Math.round(size)));

  useEffect(() => {
    const cancel = () => { drag.current = null; };
    window.addEventListener('blur', cancel);
    return () => window.removeEventListener('blur', cancel);
  }, []);

  function resize(event: PointerEvent, commit: boolean) {
    const start = drag.current;
    if (!start || event.pointerId !== start.id) return;
    if (commit) drag.current = null;
    const next = clamp(start.size + coordinate(event) - start.origin);
    if (next !== value || (commit && next !== start.size)) onChange(next, commit);
  }

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation={orientation}
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      data-mp-tooltip={hint}
      className={vertical ? 'mp-resize-v' : 'mp-resize-h'}
      onPointerDown={event => {
        if (event.button !== 0 || drag.current) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { id: event.pointerId, origin: coordinate(event), size: value };
      }}
      onPointerMove={event => resize(event, false)}
      onPointerUp={event => resize(event, true)}
      onLostPointerCapture={event => {
        if (drag.current?.id === event.pointerId) drag.current = null;
      }}
      onDoubleClick={() => onChange(defaultValue, true)}
      onKeyDown={event => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
        let next: number;
        if (event.key === (vertical ? 'ArrowRight' : 'ArrowUp')) next = value + 10;
        else if (event.key === (vertical ? 'ArrowLeft' : 'ArrowDown')) next = value - 10;
        else if (event.key === 'Home') next = min;
        else if (event.key === 'End') next = max;
        else return;
        event.preventDefault();
        onChange(clamp(next), true);
      }}
    />
  );
}
