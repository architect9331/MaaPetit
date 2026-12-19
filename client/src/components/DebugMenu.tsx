import { useEffect, useId, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';

export interface DebugOption {
  value: string;
  label: string;
  note?: string;
}

// Keep the popup inside the measured overlay. A portal may extend beyond the native window.
export function DebugMenu({ label, value, options, onChange, className = '' }: {
  label: string;
  value: string;
  options: DebugOption[];
  onChange: (value: string) => void;
  className?: string;
}) {
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  const [active, setActive] = useState<number>();
  const selected = options.findIndex(o => o.value === value);
  const open = active !== undefined;
  const index = Math.min(active ?? 0, options.length - 1);
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setActive(undefined);
    };
    document.addEventListener('pointerdown', dismiss, true);
    return () => document.removeEventListener('pointerdown', dismiss, true);
  }, [open]);
  useEffect(() => {
    if (open) document.getElementById(id + index)?.scrollIntoView({ block: 'nearest' });
  }, [open, index, id]);
  const choose = (next: string) => {
    setActive(undefined);
    trigger.current?.focus({ preventScroll: true });
    onChange(next);
  };
  return <div className={'di-menu ' + className} ref={root}
    onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setActive(undefined); }}>
    <button ref={trigger} type="button" role="combobox" aria-label={label}
      aria-expanded={open} aria-controls={open ? id : undefined}
      aria-activedescendant={open ? id + index : undefined}
      title={options[selected]?.note || label}
      onClick={() => setActive(open ? undefined : Math.max(selected, 0))}
      onKeyDown={e => {
        if (e.key === 'Escape') setActive(undefined);
        else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          setActive(open ? (index + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length
            : Math.max(selected, 0));
        } else if (open && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          choose(options[index].value);
        } else if (open && (e.key === 'Home' || e.key === 'End')) {
          e.preventDefault();
          setActive(e.key === 'Home' ? 0 : options.length - 1);
        }
      }}>
      <span className="di-clip">{options[selected]?.label || label}</span><ChevronDown size={13}/>
    </button>
    {open && <div role="listbox" aria-label={label} id={id} onMouseDown={e => { e.preventDefault(); e.stopPropagation(); }}>
      {options.map((o, i) => <div key={o.value} role="option" aria-selected={i === selected}
        id={id + i} data-active={i === index} onClick={() => choose(o.value)}>
        <div className="di-grow">{o.label}{o.note && <small>{o.note}</small>}</div>
        {i === selected && <Check size={14}/>}
      </div>)}
    </div>}
  </div>;
}
