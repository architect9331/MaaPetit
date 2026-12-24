import { ArrowDownWideNarrow, ArrowUpNarrowWide, ArrowDownUp, ChevronDown } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { SelectDropdown } from './SelectDropdown';

export type SortField<T extends string> = { label: string; value: T } & (
  | { direction: 'asc' | 'desc'; reverse: T }
  | { direction?: never; reverse?: never }
);

export function selectedSort<T extends string>(fields: readonly SortField<T>[], value: T) {
  return fields.find(field => field.value === value || field.reverse === value);
}

export function SortControl<T extends string>({ options, value, onChange, ariaLabel }: {
  options: readonly SortField<T>[];
  value: T;
  onChange: (next: T) => void;
  ariaLabel: string;
}) {
  const { t } = useTranslation();
  const field = selectedSort(options, value);
  if (!field) return null;

  const single = options.length === 1 && !!field.direction;
  const reversed = field.value !== value;
  const ascending = reversed ? field.direction === 'desc' : field.direction === 'asc';
  const Direction = ascending ? ArrowUpNarrowWide : ArrowDownWideNarrow;
  const current = t(ascending ? 'sorting.ascending' : 'sorting.descending');
  const action = t(ascending ? 'sorting.descending' : 'sorting.ascending');

  return (
    <div role="group" aria-label={ariaLabel} className="mp-segmented shrink-0">
      {!single && (
        <SelectDropdown
          align="start"
          ariaLabel={ariaLabel}
          value={field.value}
          options={options}
          minMenuWidth={field.direction ? 152 : 228}
          triggerClassName="mp-segmented-item !h-[26px]"
          title={ariaLabel}
          compactTrigger={{
            content: <>
              {!field.direction && <ArrowDownUp size={14} aria-hidden />}
              <span className="max-w-[12rem] truncate">{field.label}</span>
              <ChevronDown size={14} aria-hidden />
            </>,
          }}
          onChange={key => {
            const next = options.find(option => option.value === key);
            if (next && next !== field) onChange(next.value);
          }}
        />
      )}
      {field.direction && (
        <button
          type="button"
          className="mp-segmented-item"
          aria-label={field.label + ', ' + current + ' → ' + action}
          data-mp-tooltip={action}
          onClick={() => onChange(reversed ? field.value : field.reverse)}
        >
          <Direction size={16} aria-hidden />
          {single && field.label}
        </button>
      )}
    </div>
  );
}
