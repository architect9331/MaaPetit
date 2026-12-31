import clsx from 'clsx';

export interface ChipOption<T> {
  id: T;
  /** 不知道时不写 */
  count?: number;
}

/** 一组可多选的筛选芯片；什么都不选等于「全部」 */
export function MultiChipGroup<T extends string | number>({
  title,
  allLabel,
  options,
  selected,
  label,
  onChange,
}: {
  title: string;
  /** 「全部」按钮上的字 */
  allLabel: string;
  options: ChipOption<T>[];
  selected: T[];
  label: (id: T) => string;
  onChange: (next: T[]) => void;
}) {
  return (
    <div className="flex items-center gap-1" role="group" aria-label={title}>
      <span className="font-semibold text-text-muted mr-1">{title}</span>
      <button
        type="button"
        onClick={() => onChange([])}
        className={clsx('mp-dex-chip sm', selected.length === 0 && 'active')}
        aria-pressed={selected.length === 0}
      >
        {allLabel}
      </button>
      {options.map((option) => {
        const active = selected.includes(option.id);
        return (
          <button
            key={String(option.id)}
            type="button"
            onClick={() =>
              onChange(active ? selected.filter((id) => id !== option.id) : [...selected, option.id])
            }
            className={clsx('mp-dex-chip sm', active && 'active')}
            aria-pressed={active}
          >
            <span>{label(option.id)}</span>
            {option.count !== undefined && <span className="opacity-75 tabular-nums">{option.count}</span>}
          </button>
        );
      })}
    </div>
  );
}
