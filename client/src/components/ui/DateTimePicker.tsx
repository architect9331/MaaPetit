import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { CalendarDays, Check, ChevronLeft, ChevronRight, Clock3, Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { uiLanguage } from '@/i18n';
import { dayKey, monthGrid, nextMinute, shiftDay, shiftMonth, twoDigits, validReminder } from '@/utils/calendarTime';
import { useDropdownPosition } from './SelectDropdown';
import './DateTimePicker.css';

interface Props {
  describedBy?: string;
  hasError?: boolean;
  value: string;
  onChange: (value: string) => void | boolean;
  triggerIcon?: ReactNode;
  tooltip?: string;
  reminder?: boolean;
  disabled?: boolean;
  label?: string;
  className?: string;
  addLabel?: string;
}

function TimeColumn({ label, value, count, onChange }: {
  label: string; value: string; count: number; onChange: (value: string) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = list.current;
    const selected = el?.children[Number(value)] as HTMLElement | undefined;
    if (el && selected) el.scrollTop = selected.offsetTop - (el.clientHeight - selected.offsetHeight) / 2;
  }, [value]);

  return <div className="mp-time-column">
    <label>
      <span>{label}</span>
      <input type="text" inputMode="numeric" maxLength={2} value={value}
        onFocus={e => e.currentTarget.select()}
        onBlur={() => onChange(twoDigits(Number(value)))}
        onChange={e => {
          const next = e.target.value;
          if (/^\d{0,2}$/.test(next) && Number(next) < count) onChange(next);
        }}
        onKeyDown={e => {
          if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
          e.preventDefault();
          onChange(twoDigits((Number(value) + (e.key === 'ArrowUp' ? 1 : -1) + count) % count));
        }}
      />
    </label>
    <div ref={list} className="mp-time-list">
      {Array.from({ length: count }, (_, i) => (
        <button type="button" key={i} tabIndex={-1} aria-label={label + ' ' + twoDigits(i)}
          aria-pressed={i === Number(value)} onClick={() => onChange(twoDigits(i))}>{twoDigits(i)}</button>
      ))}
    </div>
  </div>;
}

export function DateTimePicker({ value, onChange, label, triggerIcon, tooltip, reminder = false, disabled, className, addLabel, describedBy, hasError }: Props) {
  const { t, i18n } = useTranslation();
  const locale = uiLanguage(i18n.language);
  const [open, setOpen] = useState(false);
  const dateLabel = useMemo(() => open && reminder ? new Intl.DateTimeFormat(locale, { dateStyle: 'full' }) : null, [open, reminder, locale]);
  const weekdays = useMemo(() => {
    if (!open || !reminder) return [];
    const formatter = new Intl.DateTimeFormat(locale, { weekday: 'narrow' });
    return Array.from({ length: 7 }, (_, i) => formatter.format(new Date(2024, 0, 1 + i)));
  }, [open, reminder, locale]);
  const id = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [minimum, setMinimum] = useState('');
  const [day, setDay] = useState('');
  const [month, setMonth] = useState('');
  const [hour, setHour] = useState('');
  const [minute, setMinute] = useState('');
  const closing = useRef<Animation | null>(null);
  const close = useCallback(() => {
    const panel = menuRef.current;
    if (!panel?.animate || document.documentElement.dataset.mpMotion === 'off' ||
        window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setOpen(false);
      return;
    }
    if (closing.current) return;
    panel.inert = true;
    const animation = panel.animate([{ opacity: 0, transform: 'scale(.96)' }],
      { duration: 120, easing: 'ease-in', fill: 'forwards' });
    closing.current = animation;
    animation.onfinish = () => {
      closing.current = null;
      setOpen(false);
    };
  }, []);
  const preferredHeight = reminder ? 370 : 330;
  const { position, portalZClass, hasWallpaper } = useDropdownPosition({
    open, triggerRef, menuRef, onClose: close, align: 'start',
    minWidth: reminder ? 382 : 194, maxMenuHeight: 410, preferredHeight,
  });

  const time = twoDigits(Number(hour)) + ':' + twoDigits(Number(minute));
  const selectDay = (key: string) => {
    const min = minimum;
    setDay(key);
    setMonth(key.slice(0, 7));
    if (key === min.slice(0, 10) && time < min.slice(11)) {
      setHour(min.slice(11, 13));
      setMinute(min.slice(14));
    }
  };
  const draft = reminder ? day + 'T' + time : time;
  const show = () => {
    if (closing.current) {
      closing.current.cancel();
      closing.current = null;
      if (menuRef.current) menuRef.current.inert = false;
    }
    const now = Date.now();
    const min = nextMinute(now);
    const initial = reminder ? (validReminder(value, now) ? value : min)
      : /^([01]\d|2[0-3]):[0-5]\d$/.test(value) ? value : '00:00';
    setMinimum(min);
    setHour(initial.slice(-5, -3));
    setMinute(initial.slice(-2));
    setDay(initial.slice(0, 10));
    setMonth(initial.slice(0, 7));
    setOpen(true);
  };
  const dismiss = () => {
    close();
    triggerRef.current?.focus({ preventScroll: true });
  };
  const commit = () => {
    if (reminder && !validReminder(draft, Date.now())) {
      setMinimum(nextMinute(Date.now()));
      return;
    }
    if (onChange(draft) !== false) dismiss();
  };
  useEffect(() => () => closing.current?.cancel(), []);
  useEffect(() => {
    if (disabled) close();
    if (!open || !reminder) return;
    const timer = window.setInterval(() => setMinimum(nextMinute(Date.now())), 1000);
    return () => window.clearInterval(timer);
  }, [open, reminder, disabled, close]);

  const visible = open && !!position;
  useLayoutEffect(() => {
    if (!visible) return;
    const panel = menuRef.current;
    panel?.querySelector<HTMLElement>('[data-day][aria-pressed=true], input')?.focus({ preventScroll: true });
  }, [visible]);

  const handleKeys = (e: KeyboardEvent<HTMLDivElement>) => {
    e.stopPropagation();
    e.nativeEvent.stopPropagation();
    if (e.nativeEvent.isComposing) return;
    const target = e.target as HTMLElement;
    if (e.key === 'Tab') {
      const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('input,button:not(:disabled):not([tabindex="-1"])'));
      const index = items.indexOf(target);
      e.preventDefault();
      items[(index + (e.shiftKey ? -1 : 1) + items.length) % items.length]?.focus();
    } else if (e.key === 'Enter' && target.tagName === 'INPUT') {
      e.preventDefault();
      commit();
    } else if (target.dataset.day) {
      const steps: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
      const next = steps[e.key] ? shiftDay(target.dataset.day, steps[e.key])
        : e.key === 'PageUp' || e.key === 'PageDown' ? shiftMonth(target.dataset.day, e.key === 'PageUp' ? -1 : 1) : '';
      if (!next) return;
      e.preventDefault();
      if (next < minimum.slice(0, 10)) return;
      selectDay(next);
      requestAnimationFrame(() => menuRef.current?.querySelector<HTMLElement>('[data-day="' + next + '"]')?.focus());
    }
  };

  const today = dayKey(new Date());
  const tight = position && position.maxHeight < (reminder && position.width >= 352 ? 329 : preferredHeight);
  const caption = addLabel ?? label ?? t('picker.time');
  const Icon = reminder ? CalendarDays : Clock3;
  const formatted = !triggerIcon && reminder && value
    ? new Date(value).toLocaleString(locale, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    : value || '--:--';
  const start = month + '-01';
  const firstDay = minimum.slice(0, 10);
  const invalid = reminder && (draft < minimum || !validReminder(draft, Date.now()));

  return <>
    <button type="button" ref={triggerRef} disabled={disabled}
      data-mp-tooltip={open ? undefined : tooltip}
      className={triggerIcon ? 'mp-action mp-action-quiet mp-action-icon' : addLabel ? 'mp-btn mp-btn-sm' : 'mp-input mp-date-trigger ' + (className ?? '')}
      aria-describedby={describedBy} aria-invalid={hasError || undefined}
      aria-label={triggerIcon ? caption : addLabel ?? caption + ' ' + formatted} aria-expanded={open} aria-haspopup="dialog" aria-controls={visible ? id : undefined}
      onKeyDown={e => {
        if (e.key === 'ArrowDown' && !open) { e.preventDefault(); show(); }
      }}
      onClick={() => open && !closing.current ? close() : show()}>
      {triggerIcon ?? (addLabel ? <><Plus size={14}/>{addLabel}</> : <><span className="truncate">{formatted}</span><Icon size={16}/></>)}
    </button>
    {visible && createPortal(
      <div className={hasWallpaper ? 'has-background-image' : undefined}>
        <div id={id} ref={menuRef} role="dialog" aria-label={caption}
          className={'mp-date-popup mxu-overlay-surface ' + portalZClass} onKeyDown={handleKeys}
          style={{ top: tight ? '50%' : position.top, bottom: tight ? undefined : position.bottom,
            translate: tight ? '0 -50%' : undefined, left: position.left, width: position.width,
            maxHeight: tight ? 'calc(100dvh - 80px)' : position.maxHeight,
            transformOrigin: tight ? 'center' : 'left ' + (position.placement === 'top' ? 'bottom' : 'top') }}>
          <div className="mp-date-body">
            {reminder && <div className="mp-date-calendar">
              <div className="mp-date-month">
                <strong aria-live="polite">{new Date(start + 'T12:00').toLocaleDateString(locale, { year: 'numeric', month: 'long' })}</strong>
                {[-1, 1].map(delta => <button type="button" key={delta}
                  aria-label={t(delta < 0 ? 'stats.page.header.prevMonth' : 'stats.page.header.nextMonth')}
                  disabled={delta < 0 && month <= firstDay.slice(0, 7)}
                  onClick={() => setMonth(shiftMonth(start, delta).slice(0, 7))}>
                  {delta < 0 ? <ChevronLeft size={16}/> : <ChevronRight size={16}/>}
                </button>)}
              </div>
              <div className="mp-date-grid" key={month}>
                {weekdays.map((name, i) => <span key={i}>{name}</span>)}
                {monthGrid(month).map(key => <button type="button" key={key} data-day={key}
                  data-outside={!key.startsWith(month)} disabled={key < firstDay}
                  aria-label={dateLabel?.format(new Date(key + 'T12:00'))}
                  aria-current={key === today ? 'date' : undefined} aria-pressed={key === day}
                  tabIndex={key === (day.startsWith(month) ? day : start < firstDay ? firstDay : start) ? 0 : -1}
                  onClick={() => selectDay(key)}>{Number(key.slice(-2))}</button>)}
              </div>
            </div>}
            <div className="mp-date-clock">
              <TimeColumn label={t('picker.hour')} value={hour} count={24} onChange={setHour}/>
              <TimeColumn label={t('picker.minute')} value={minute} count={60} onChange={setMinute}/>
            </div>
          </div>
          {invalid && <p role="status" className="text-xs text-error mt-2">{t('aggregator.subscriptions.timeMustBeFuture')}</p>}
          <div className="mp-date-footer">
            {reminder && <>
              <button type="button" disabled={today < firstDay} onClick={() => selectDay(today)}>{t('stats.page.header.today')}</button>
              <button type="button" onClick={() => selectDay(shiftDay(today, 1))}>{t('picker.tomorrow')}</button>
            </>}
            <button type="button" className="ml-auto" onClick={dismiss}>{t('common.cancel')}</button>
            <button type="button" className="mp-btn mp-btn-primary" disabled={invalid} onClick={commit}>
              <Check size={14}/>{t('common.confirm')}
            </button>
          </div>
        </div>
      </div>, document.body)}
  </>;
}
