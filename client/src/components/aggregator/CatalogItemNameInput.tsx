import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type Ref } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { searchShopItemCatalog } from '@/services/aggregatorService';
import type { ShopItemCatalogEntry } from '@/market/contract';
import type { AggregatorSource } from '@/types/config';
import { useDropdownPosition } from '../ui/SelectDropdown';
import { inputClass } from './AggregatorDialog';
import {
  expandLocalizedMarketSearch,
  marketItemName,
  resolvePrimaryChineseSearch,
  searchLocalizedMarketCatalog,
} from './aggregatorLocale';
import { isGametaSource } from './aggregatorUtils';

/** Single-line item name input with debounced catalog autocomplete scoped to the active source. */
export function CatalogItemNameInput({
  value,
  onChange,
  onSelectCanonical,
  localizeSelection = false,
  disabled = false,
  maxLength = 15,
  placeholder,
  ariaLabel,
  inputRef,
  source,
}: {
  value: string;
  onChange: (next: string) => void;
  onSelectCanonical?: (canonicalName: string, displayName: string) => void;
  localizeSelection?: boolean;
  disabled?: boolean;
  maxLength?: number;
  placeholder?: string;
  ariaLabel?: string;
  inputRef?: Ref<HTMLInputElement>;
  source?: AggregatorSource;
}) {
  const { t, i18n } = useTranslation();
  const listId = useId();
  const optionId = (index: number) => `${listId}-option-${index}`;
  const [query, setQuery] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<ShopItemCatalogEntry[]>([]);
  const [highlighted, setHighlighted] = useState(-1);
  const localInputRef = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLUListElement>(null);
  const activeOptionRef = useRef<HTMLLIElement>(null);

  const setMergedInputRef = useCallback((node: HTMLInputElement | null) => {
    localInputRef.current = node;
    if (typeof inputRef === 'function') {
      inputRef(node);
    } else if (inputRef && 'current' in inputRef) {
      (inputRef as { current: HTMLInputElement | null }).current = node;
    }
  }, [inputRef]);

  const closeMenu = useCallback(() => {
    setQuery(null);
  }, []);

  const menuOpen = query === value && !disabled && suggestions.length > 0;
  const { position, hasWallpaper, portalZClass } = useDropdownPosition({
    open: menuOpen,
    triggerRef: localInputRef,
    menuRef,
    onClose: closeMenu,
    minWidth: 180,
    maxMenuHeight: 224,
    align: 'start',
  });

  useEffect(() => {
    // useDropdownPosition handles outside clicks once the list is visible.
    if (query === null || menuOpen) return;
    const dismissOutside = (event: MouseEvent) => {
      if (event.target !== localInputRef.current) closeMenu();
    };
    document.addEventListener('mousedown', dismissOutside, true);
    return () => document.removeEventListener('mousedown', dismissOutside, true);
  }, [query, menuOpen, closeMenu]);

  useLayoutEffect(() => {
    activeOptionRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [highlighted]);

  useLayoutEffect(() => {
    // Invalidate both the visible options and the pending lookup on each edit or dismissal.
    setSuggestions([]);
    setHighlighted(-1);
    if (query === null) return;
    const input = localInputRef.current;
    const trimmed = query.trim();
    if (!trimmed || disabled || query !== value || !input || document.activeElement !== input) {
      closeMenu();
      return;
    }

    let cancelled = false;
    const isCurrent = () => !cancelled && document.activeElement === input && input.value === query;
    const timer = setTimeout(async () => {
      if (!isCurrent()) return;
      try {
        let entries: ShopItemCatalogEntry[] = [];
        if (localizeSelection) {
          const localMatches = searchLocalizedMarketCatalog(trimmed, i18n.language, 10);
          if (localMatches.length > 0) {
            entries = localMatches.map((itemName) => ({ id: itemName, itemName }));
          }
        }
        if (entries.length === 0) {
          const keyword = isGametaSource(source)
            ? expandLocalizedMarketSearch(trimmed, i18n.language)
            : localizeSelection
              ? (resolvePrimaryChineseSearch(trimmed, i18n.language) || trimmed)
              : trimmed;
          entries = await searchShopItemCatalog(keyword, localizeSelection ? 8 : 5, source);
        }
        if (!isCurrent()) return;
        const filtered = entries.filter(entry => {
          const canonical = entry.itemName.trim();
          const localized = localizeSelection ? marketItemName(canonical, i18n.language).trim() : canonical;
          return canonical !== trimmed && localized !== trimmed;
        });
        if (filtered.length) setSuggestions(filtered);
        else closeMenu();
      } catch {
        if (isCurrent()) closeMenu();
      }
    }, 200);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, value, disabled, source, i18n.language, localizeSelection, closeMenu]);

  const pick = (entry: ShopItemCatalogEntry) => {
    const nextValue = localizeSelection ? marketItemName(entry.itemName, i18n.language) : entry.itemName;
    closeMenu();
    onChange(nextValue);
    onSelectCanonical?.(entry.itemName, nextValue);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (query === null) return;
    if (event.key === 'Escape' || event.key === 'Tab') {
      if (event.key === 'Escape') event.preventDefault();
      closeMenu();
      return;
    }
    // Enter must not publish the form while suggestions are pending or unhighlighted.
    if (event.key === 'Enter') event.preventDefault();
    if (!menuOpen || event.currentTarget.value !== query) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setHighlighted(prev => (prev + 1) % suggestions.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setHighlighted(prev => (prev <= 0 ? suggestions.length - 1 : prev - 1));
    } else if (event.key === 'Enter' && highlighted >= 0) {
      pick(suggestions[highlighted]);
    }
  };

  const menuContent = menuOpen && position ? (
    <ul
      ref={menuRef}
      id={listId}
      role="listbox"
      aria-label={t('aggregator.catalog.suggestionsLabel')}
      style={{
        top: position.top,
        bottom: position.bottom,
        left: position.left,
        width: position.width,
        maxHeight: position.maxHeight,
      }}
      className={`mxu-overlay-surface fixed overflow-y-auto rounded-panel border border-border-strong bg-bg-elevated py-1 shadow-[var(--mp-shadow-popover)] ${portalZClass}`}
    >
      {suggestions.map((entry, index) => (
        <li
          key={entry.id || entry.itemName}
          id={optionId(index)}
          ref={index === highlighted ? activeOptionRef : undefined}
          role="option"
          aria-selected={index === highlighted}
        >
          <button
            type="button"
            tabIndex={-1}
            onMouseDown={e => e.preventDefault()}
            onClick={() => pick(entry)}
            onMouseMove={() => setHighlighted(index)}
            className={`w-full px-3 py-1.5 text-left text-sm transition-colors ${
              index === highlighted
                ? 'bg-[var(--mp-accent-soft)] text-accent font-medium'
                : 'text-text-primary hover:bg-bg-hover'
            }`}
          >
            <span className="block truncate">{marketItemName(entry.itemName, i18n.language)}</span>
          </button>
        </li>
      ))}
    </ul>
  ) : null;

  return (
    <div className="relative min-w-0">
      <input
        ref={setMergedInputRef}
        className={inputClass}
        value={value}
        maxLength={maxLength}
        disabled={disabled}
        placeholder={placeholder}
        aria-label={ariaLabel ?? t('aggregator.itemName')}
        autoComplete="off"
        role="combobox"
        aria-expanded={menuOpen}
        aria-controls={menuOpen ? listId : undefined}
        aria-activedescendant={menuOpen && highlighted >= 0 ? optionId(highlighted) : undefined}
        aria-autocomplete="list"
        onChange={e => {
          setQuery(e.currentTarget.value);
          onChange(e.currentTarget.value);
        }}
        onBlur={closeMenu}
        onKeyDown={handleKeyDown}
      />
      {menuContent && typeof document !== 'undefined' && createPortal(
        hasWallpaper ? <div className="has-background-image">{menuContent}</div> : menuContent,
        document.body,
      )}
    </div>
  );
}
