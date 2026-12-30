import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, ChevronUp, Gift, Search, X } from 'lucide-react';
import clsx from 'clsx';
import { HandbookItemIcon } from '@/components/items/HandbookItemIcon';
import { type Choice, type Section, sections } from '@/catalog/anchorCatalog';
import { suggestions, type Plan, type PlanTarget } from '@/records/isletFilters';
import { toggleAnchorSection, useAnchorSections } from '@/records/isletFilters/store';
import type { Marked } from '@/records/marks';

interface Props {
  catalog: Choice[];
  plan: Plan;
  opened: Marked;
  onChange: (targets: Set<PlanTarget>) => void;
  onMissing: (value: boolean) => void;
}

export function IsletPlanner({ catalog, plan, opened, onChange, onMissing }: Props) {
  const { t } = useTranslation();
  const expanded = useAnchorSections();
  const [query, setQuery] = useState('');
  const [show, setShow] = useState(false);
  const picker = useRef<HTMLDivElement>(null);
  const label = (key: Section) => t(`handbook.plan.${key}`);
  const results = show ? suggestions(catalog, plan, opened, query.trim(), label) : [];

  useEffect(() => {
    if (!show) return;
    const outside = (event: PointerEvent) => {
      if (!picker.current?.contains(event.target as Node)) { setShow(false); setQuery(''); }
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [show]);

  const toggle = (key: PlanTarget) => {
    const next = new Set(plan.targets);
    if (next.has(key)) next.delete(key);
    else {
      const entry = catalog.find((item) => item.key === key);
      // 将整类和其中某一项视为同一筛选范围的两种选法。
      if (entry && entry.section !== 'flowers' && entry.section !== 'specialty') next.delete(entry.section);
      if (!entry) {
        for (const option of catalog) if (option.section === key) next.delete(option.key);
      }
      next.add(key);
    }
    setQuery('');
    onChange(next);
  };

  return (
    <div className="mp-anchor-picker" ref={picker} onKeyDown={(event) => {
      if (show && event.key === 'Escape') {
        event.stopPropagation();
        event.preventDefault();
        setQuery('');
        setShow(false);
      }
    }}>
      <div className="mp-anchor-input">
        <Search size={14} />
        <input aria-label={t('handbook.plan.find')} placeholder={t('handbook.plan.find')}
          value={query} autoComplete="off" onFocus={() => setShow(true)} onClick={() => setShow(true)}
          onChange={(e) => { setQuery(e.target.value); setShow(true); }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'Backspace' && !query && plan.targets.size) toggle([...plan.targets][plan.targets.size - 1]);
            if (e.key !== 'Enter') return;
            e.preventDefault();
            const group = sections.find((key) => label(key) === query.trim());
            if (group && group !== 'flowers' && group !== 'specialty' && results.length) {
              toggle(group);
              return;
            }
            const exact = results.find((item) => item.name.toLowerCase() === query.trim().toLowerCase());
            const first = exact ?? (results.length === 1 ? results[0] : undefined);
            if (first && query.trim() && !plan.targets.has(first.key)) toggle(first.key);
            else if (!query.trim()) setShow(false);
          }} />
        {show && <button type="button" aria-label={t('common.close')} onClick={() => { setShow(false); setQuery(''); }}>
          <X size={15} />
        </button>}
        <label><input type="checkbox" checked={plan.missingOnly} onChange={(e) => onMissing(e.target.checked)} />
          {t('handbook.plan.missing')}</label>
      </div>
      {plan.targets.size > 0 && (
        <div className="mp-anchor-chips">
          {[...plan.targets].map((key) => {
            const entry = catalog.find((item) => item.key === key);
            const name = entry?.name ?? t(`handbook.plan.${key}`);
            return (
              <button type="button" key={key} onClick={() => toggle(key)} aria-label={t('handbook.plan.removed') + ' ' + name}>
                {entry && <HandbookItemIcon name={entry.icon} size={28} className="!p-0 !bg-transparent" />}
                {name}<X size={12} />
              </button>
            );
          })}
          <button type="button" onClick={() => { setQuery(''); onChange(new Set()); }}>{t('handbook.clear')}</button>
        </div>
      )}
      {show && (
        <div className="mp-anchor-options" role="group" aria-label={t('handbook.plan.suggestions')}>
          {!results.length && <p className="p-3 text-sm">{t('handbook.noResults')}</p>}
          {sections.map((section) => {
            const items = results.filter((item) => item.section === section);
            if (!items.length) return null;
            const full = expanded.has(section) || !!query.trim();
            const shortcut = section !== 'flowers' && section !== 'specialty';
            return (
              <div className="mp-anchor-category" key={section}>
                {shortcut ? <button type="button" aria-pressed={plan.targets.has(section)}
                  onClick={() => toggle(section)}>{label(section)}</button> : <strong>{label(section)}</strong>}
                <div className={clsx('mp-anchor-options-row', full && 'is-full')}>
                  {items.map((entry) => (
                    <button type="button" key={entry.key} aria-label={entry.name} data-mp-tooltip={entry.name}
                      aria-pressed={plan.targets.has(entry.key)} onClick={() => toggle(entry.key)}>
                      <HandbookItemIcon name={entry.icon} size={36} className="!p-0 !bg-transparent !text-inherit" fallbackIcon={section === 'card' ? <Gift size={16} /> : undefined} />
                      {(section === 'flowers' || section === 'specialty' || section === 'card' || query.trim()) && <span>{entry.name}</span>}
                    </button>
                  ))}
                </div>
                {!query.trim() && <button type="button" className="mp-anchor-more"
                  aria-expanded={full} aria-label={t(full ? 'handbook.plan.collapse' : 'handbook.plan.expand') + label(section)}
                  onClick={() => toggleAnchorSection(section)}>
                  {full ? <ChevronUp size={16} /> : <>…<ChevronDown size={14} /></>}
                </button>}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
