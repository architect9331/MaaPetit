import { useCallback, useEffect, useRef, useState, type Ref } from 'react';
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
  const [suggestions, setSuggestions] = useState<ShopItemCatalogEntry[]>([]);
  const [open, setOpen] = useState(false);
  const [highlighted, setHighlighted] = useState(-1);
  const skipNextQueryRef = useRef<string | null>(null);
  const localInputRef = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLUListElement>(null);

  const setMergedInputRef = useCallback((node: HTMLInputElement | null) => {
    localInputRef.current = node;
    if (typeof inputRef === 'function') {
      inputRef(node);
    } else if (inputRef && 'current' in inputRef) {
      (inputRef as { current: HTMLInputElement | null }).current = node;
    }
  }, [inputRef]);

  const closeMenu = useCallback(() => {
    setOpen(false);
    setHighlighted(-1);
  }, []);

  const menuOpen = open && suggestions.length > 0;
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
    const trimmed = value.trim();
    if (!trimmed || disabled) {
      setSuggestions([]);
      setOpen(false);
      setHighlighted(-1);
      return;
    }
    if (skipNextQueryRef.current === trimmed) {
      skipNextQueryRef.current = null;
      return;
    }

    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        let entries: ShopItemCatalogEntry[] = [];
        if (localizeSelection) {
          const localMatches = searchLocalizedMarketCatalog(trimmed, i18n.language, 10);
          if (localMatches.length > 0) {
            entries = localMatches.map((itemName) => ({ id: itemName, itemName }));
          }
        }
        if (entries.length === 0) {
          const query = isGametaSource(source)
            ? expandLocalizedMarketSearch(trimmed, i18n.language)
            : localizeSelection
              ? (resolvePrimaryChineseSearch(trimmed, i18n.language) || trimmed)
              : trimmed;
          entries = await searchShopItemCatalog(query, localizeSelection ? 8 : 5, source);
        }
        if (cancelled) return;
        const filtered = entries.filter(entry => {
          const canonical = entry.itemName.trim();
          const localized = localizeSelection ? marketItemName(canonical, i18n.language).trim() : canonical;
          return canonical !== trimmed && localized !== trimmed;
        });
        setSuggestions(filtered);
        setHighlighted(-1);
        setOpen(filtered.length > 0);
      } catch {
        if (!cancelled) {
          setSuggestions([]);
          setOpen(false);
        }
      }
    }, 200);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [value, disabled, source, i18n.language, localizeSelection]);

  const pick = (entry: ShopItemCatalogEntry) => {
    const nextValue = localizeSelection ? marketItemName(entry.itemName, i18n.language) : entry.itemName;
    skipNextQueryRef.current = nextValue.trim();
    onChange(nextValue);
    onSelectCanonical?.(entry.itemName, nextValue);
    setSuggestions([]);
    setHighlighted(-1);
    setOpen(false);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Escape' && open) {
      event.preventDefault();
      closeMenu();
      return;
    }
    if (!open || suggestions.length === 0) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setHighlighted(prev => (prev + 1) % suggestions.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setHighlighted(prev => (prev <= 0 ? suggestions.length - 1 : prev - 1));
    } else if (event.key === 'Enter' && highlighted >= 0) {
      event.preventDefault();
      pick(suggestions[highlighted]);
    }
  };

  const menuContent = menuOpen && position ? (
    <ul
      ref={menuRef}
      role="listbox"
      aria-label={t('aggregator.catalog.suggestionsLabel')}
      style={{
        top: position.top,
        bottom: position.bottom,
        left: position.left,
        width: position.width,
        maxHeight: position.maxHeight,
      }}
      className={`mxu-overlay-surface fixed overflow-y-auto rounded-[10px] border border-border-strong bg-bg-elevated py-1 shadow-[var(--mp-shadow-popover)] ${portalZClass}`}
    >
      {suggestions.map((entry, index) => (
        <li key={entry.id || entry.itemName} role="option" aria-selected={index === highlighted}>
          <button
            type="button"
            onMouseDown={e => e.preventDefault()}
            onClick={() => pick(entry)}
            onMouseEnter={() => setHighlighted(index)}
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
        aria-autocomplete="list"
        onChange={e => onChange(e.target.value)}
        onKeyDown={handleKeyDown}
      />
      {menuContent && typeof document !== 'undefined' && createPortal(
        hasWallpaper ? <div className="has-background-image">{menuContent}</div> : menuContent,
        document.body,
      )}
    </div>
  );
}
