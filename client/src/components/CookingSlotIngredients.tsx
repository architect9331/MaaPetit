import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import clsx from 'clsx';
import { useTranslation } from 'react-i18next';
import { ChevronDown, Layers } from 'lucide-react';
import { matchesHandbookQuery } from '@/utils/handbook';
import { SearchInput } from './ui/SearchInput';
import { useDropdownPosition } from './ui/SelectDropdown';
import { CheckboxMark } from './ui/TriStateCheckbox';

export interface SlotIngredientOption {
  id: string;
  name: string;
  /** 范围内能用的个数；没有库存记录时不给 */
  stock?: number;
}

/** 能放进这一格的食材组：count 是其中能放的种数 */
export interface SlotGroupOption {
  ref: string;
  name: string;
  count: number;
  stock?: number;
}

export interface CookingSlotIngredientsProps {
  /** 勾选的食材（材料 id）和食材组（`group:…`） */
  value: readonly string[];
  options: readonly SlotIngredientOption[];
  /** 排在单种食材上面 */
  groups?: readonly SlotGroupOption[];
  /** 勾选的展开后一共几种、能用几个（食材组和单种食材有重叠时只算一次） */
  total?: { count: number; stock?: number };
  /** 一种都不选时的说法 */
  autoLabel: string;
  ariaLabel: string;
  onChange: (ids: string[]) => void;
  disabled?: boolean;
}

/** 可选的食材不少于这么多种时才放搜索框 */
const SEARCH_FROM = 9;

/**
 * 清单里一格用什么食材：不选就是默认（游戏自动放，或自动选最便宜的），可以勾一种或几种，
 * 也可以勾食材组（排在最上面），两样可以一起勾。
 * 勾选时菜单不关，方便接着勾；勾了几种时智能体一种用完换下一种，所以不分先后。
 */
export function CookingSlotIngredients({
  value,
  options,
  groups = [],
  total,
  autoLabel,
  ariaLabel,
  onChange,
  disabled = false,
}: CookingSlotIngredientsProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const menuId = useId();
  const close = useCallback(() => setOpen(false), []);
  const { position, hasWallpaper, portalZClass } = useDropdownPosition({
    open,
    triggerRef,
    menuRef,
    onClose: close,
    minWidth: 240,
    maxMenuHeight: 340,
    align: 'start',
  });
  const placed = position !== null;

  useEffect(() => {
    if (!open) return;
    setQuery('');
  }, [open]);
  useEffect(() => {
    if (open && placed) searchRef.current?.focus();
  }, [open, placed]);
  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  const chosen = useMemo(() => new Set(value), [value]);
  const picked = options.filter((option) => chosen.has(option.id));
  const optionText = (option: SlotIngredientOption) =>
    option.stock === undefined
      ? option.name
      : t('cookingWorkbench.autoCookMaterialStock', { name: option.name, count: option.stock });
  const pickedGroups = groups.filter((group) => chosen.has(group.ref));
  // 勾了、但现在用不了的：组删掉了，或成员都放不进这一格
  const lost = value.filter((id) => !groups.some((group) => group.ref === id) && !options.some((option) => option.id === id));
  const known = picked.every((option) => option.stock !== undefined);
  const count = total?.count ?? picked.length;
  const stock = total ? total.stock : known ? picked.reduce((sum, option) => sum + (option.stock ?? 0), 0) : undefined;
  const many =
    stock === undefined
      ? t('cookingWorkbench.autoCookMaterialMany', { count })
      : t('cookingWorkbench.autoCookMaterialManyStock', { count, stock });
  const text =
    picked.length + pickedGroups.length === 0
      ? autoLabel
      : pickedGroups.length === 0 && picked.length === 1
        ? optionText(picked[0])
        : pickedGroups.length === 1 && picked.length === 0
          ? [pickedGroups[0].name, t('cookingWorkbench.groupKinds', { count }), stock].filter((part) => part !== undefined).join(' · ')
          : many;
  const shown = options.filter((option) => matchesHandbookQuery(query, option.name));
  const shownGroups = groups.filter((group) => matchesHandbookQuery(query, group.name));
  const toggle = (id: string) => onChange(chosen.has(id) ? value.filter((other) => other !== id) : [...value, id]);
  const heading = 'px-2.5 pb-0.5 pt-1.5 text-caption font-semibold text-text-muted';
  const row = 'flex w-full items-center gap-2 rounded-sm px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-bg-hover';

  const menu = open && position && (
    <div
      ref={menuRef}
      id={menuId}
      role="dialog"
      aria-label={ariaLabel}
      data-slot-ingredients-menu
      style={{ top: position.top, bottom: position.bottom, left: position.left, width: position.width, maxHeight: position.maxHeight }}
      className={clsx(
        'mxu-overlay-surface fixed flex flex-col rounded-panel border border-border-strong bg-bg-elevated shadow-[var(--mp-shadow-popover)] outline-none',
        portalZClass,
      )}
    >
      {options.length + groups.length >= SEARCH_FROM && (
        <div className="shrink-0 border-b border-border/70 p-1.5">
          <SearchInput
            ref={searchRef}
            type="text"
            value={query}
            onChange={setQuery}
            placeholder={t('cookingWorkbench.slotPickerSearchPlaceholder')}
            compact
          />
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto p-1">
        {!query.trim() && (
          <button
            type="button"
            className={clsx(row, value.length === 0 && 'mp-btn-selected')}
            aria-pressed={value.length === 0}
            data-slot-ingredient=""
            onClick={() => {
              onChange([]);
              close();
              triggerRef.current?.focus();
            }}
          >
            {autoLabel}
          </button>
        )}
        {!query.trim() && lost.length > 0 && (
          <button type="button" role="checkbox" aria-checked data-slot-ingredient-lost className={row}
            onClick={() => onChange(value.filter((id) => !lost.includes(id)))}>
            <CheckboxMark state="on" />
            <span className="min-w-0 flex-1 text-warning">{t('cookingWorkbench.groupLost', { count: lost.length })}</span>
          </button>
        )}
        {shownGroups.length > 0 && <p className={heading}>{t('cookingWorkbench.groups')}</p>}
        {shownGroups.map((group) => (
          <button
            key={group.ref}
            type="button"
            role="checkbox"
            aria-checked={chosen.has(group.ref)}
            data-slot-ingredient={group.ref}
            className={row}
            onClick={() => toggle(group.ref)}
          >
            <CheckboxMark state={chosen.has(group.ref) ? 'on' : 'off'} />
            <Layers className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden />
            <span className="min-w-0 flex-1 truncate font-semibold text-text-primary">{group.name}</span>
            <span className="shrink-0 tabular-nums text-text-muted">
              {t('cookingWorkbench.groupKinds', { count: group.count })}
              {group.stock !== undefined && ` · ${group.stock}`}
            </span>
          </button>
        ))}
        {shownGroups.length > 0 && shown.length > 0 && <p className={heading}>{t('cookingWorkbench.groupSingles')}</p>}
        {shown.map((option) => {
          const active = chosen.has(option.id);
          return (
            <button
              key={option.id}
              type="button"
              role="checkbox"
              aria-checked={active}
              data-slot-ingredient={option.id}
              className={row}
              onClick={() => toggle(option.id)}
            >
              <CheckboxMark state={active ? 'on' : 'off'} />
              <span className="min-w-0 flex-1 truncate text-text-primary">{option.name}</span>
              {option.stock !== undefined && <span className="shrink-0 tabular-nums text-text-muted">{option.stock}</span>}
            </button>
          );
        })}
        {shown.length + shownGroups.length === 0 && (
          <p className="px-2.5 py-3 text-center text-xs text-text-muted">{t('cookingWorkbench.slotPickerEmpty')}</p>
        )}
      </div>
      <p className="shrink-0 border-t border-border/70 px-2.5 py-1.5 text-caption text-text-muted">
        {t('cookingWorkbench.autoCookMaterialManyHint')}
      </p>
    </div>
  );

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={`${ariaLabel}: ${text}`}
        disabled={disabled}
        data-slot-ingredients={value.join(',')}
        onClick={() => setOpen((shownNow) => !shownNow)}
        className={clsx(
          'mp-select-trigger mp-control-sm flex max-w-56 min-w-0 items-center justify-between gap-2 text-left transition-colors',
          disabled ? 'cursor-not-allowed opacity-55' : 'cursor-pointer',
        )}
      >
        <span className="min-w-0 flex-1 truncate">{text}</span>
        <ChevronDown className={clsx('h-3.5 w-3.5 shrink-0 text-text-secondary transition-transform', open && 'rotate-180')} />
      </button>
      {menu && createPortal(hasWallpaper ? <div className="has-background-image">{menu}</div> : menu, document.body)}
    </>
  );
}
