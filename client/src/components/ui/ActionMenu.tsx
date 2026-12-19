import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import clsx from 'clsx';
import { Check, MoreHorizontal } from 'lucide-react';
import { Button, type ButtonVariant } from './Button';
import { useDropdownPosition } from './SelectDropdown';

export interface ActionMenuItem {
  id?: string;
  label: string;
  icon?: ReactNode;
  onSelect?: () => void;
  disabled?: boolean;
  tone?: 'default' | 'danger' | 'warning';
  checked?: boolean;
  shortcut?: string;
  separatorBefore?: boolean;
}

export interface ActionMenuProps {
  /** Accessible name of the trigger; also the fallback menu label. */
  label: string;
  /** Optional hover tooltip when the visible label is intentionally shortened. */
  tooltip?: string;
  items: readonly ActionMenuItem[];
  icon?: ReactNode;
  /** Show label text next to the icon, e.g. a current identity or source. */
  showLabel?: boolean;
  variant?: ButtonVariant;
  collapseLabel?: boolean;
  align?: 'start' | 'end';
  className?: string;
}

function getEnabledItems(items: HTMLButtonElement[]) {
  return items.filter((item) => !item.disabled);
}

/** Shared dropdown menu for page-header actions and compact toolbars. */
export function ActionMenu({
  label,
  tooltip,
  items,
  icon,
  showLabel = false,
  variant = 'quiet',
  collapseLabel = false,
  align = 'end',
  className,
}: ActionMenuProps) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const shouldFocusOnOpenRef = useRef(false);

  const close = useCallback(() => {
    shouldFocusOnOpenRef.current = false;
    setOpen(false);
  }, []);
  const { position, hasWallpaper, portalZClass } = useDropdownPosition({
    open,
    triggerRef,
    menuRef,
    onClose: close,
    minWidth: 200,
    maxMenuHeight: 380,
    align,
  });

  useEffect(() => {
    if (!open || !position || !shouldFocusOnOpenRef.current) return;
    shouldFocusOnOpenRef.current = false;
    const buttons = getEnabledItems(
      Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []),
    );
    const selected = buttons.find((button) => button.getAttribute('aria-checked') === 'true');
    (selected ?? buttons[0])?.focus();
  }, [open, position]);

  const focusMenuItem = (offset: number | 'first' | 'last') => {
    const buttons = getEnabledItems(
      Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []),
    );
    if (!buttons.length) return;
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    let next: number;
    if (offset === 'first') next = 0;
    else if (offset === 'last') next = buttons.length - 1;
    else if (current < 0) next = offset > 0 ? 0 : buttons.length - 1;
    else next = (current + offset + buttons.length) % buttons.length;
    buttons[next]?.focus();
  };

  const handleMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      focusMenuItem(1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      focusMenuItem(-1);
    } else if (event.key === 'Home') {
      event.preventDefault();
      focusMenuItem('first');
    } else if (event.key === 'End') {
      event.preventDefault();
      focusMenuItem('last');
    } else if (event.key === 'Tab') {
      setOpen(false);
    }
  };

  return (
    <div className={clsx('relative inline-flex shrink-0', className)}>
      <Button
        ref={triggerRef}
        variant={variant}
        icon={icon ?? <MoreHorizontal className="size-4" />}
        iconOnly={!showLabel}
        collapseLabel={collapseLabel}
        ariaLabel={showLabel ? undefined : label}
        tooltip={tooltip ?? label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => {
          shouldFocusOnOpenRef.current = !open;
          setOpen((current) => !current);
        }}
        className={clsx(showLabel && 'max-w-[220px]')}
      >
        {showLabel ? <span className="truncate">{label}</span> : null}
      </Button>

      {position &&
        typeof document !== 'undefined' &&
        createPortal(
          (() => {
            const content = (
              <div
                ref={menuRef}
                id={menuId}
                role="menu"
                inert={!open}
                aria-hidden={!open}
                data-mp-select-menu="true"
                aria-label={label}
                onKeyDown={handleMenuKeyDown}
                style={{
                  position: 'fixed',
                  top: position.top,
                  bottom: position.bottom,
                  left: position.left,
                  minWidth: position.width,
                  maxHeight: position.maxHeight,
                  transformOrigin: position.bottom != null ? 'bottom' : 'top',
                }}
                className={clsx(
                  'mxu-overlay-surface overflow-y-auto rounded-panel border border-border-strong bg-bg-elevated p-1 shadow-[var(--mp-shadow-popover)]',
                  portalZClass,
                )}
              >
                {items.map((item, index) => (
                  <div key={item.id ?? `${item.label}-${index}`}>
                    {item.separatorBefore && index > 0 && (
                      <div role="separator" className="my-1 h-px bg-border" />
                    )}
                    <button
                      type="button"
                      role="menuitem"
                      aria-checked={item.checked}
                      disabled={item.disabled}
                      className={clsx(
                        'flex min-h-8 w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-reading transition-colors',
                        item.disabled
                          ? 'cursor-not-allowed text-text-muted opacity-55'
                          : item.tone === 'danger'
                            ? 'text-error hover:bg-error/10'
                            : item.tone === 'warning'
                              ? 'text-warning hover:bg-warning/10'
                              : 'text-text-primary hover:bg-bg-hover',
                      )}
                      onClick={() => {
                        if (item.disabled) return;
                        item.onSelect?.();
                        setOpen(false);
                        triggerRef.current?.focus();
                      }}
                    >
                      {item.icon && <span className="inline-flex shrink-0 items-center">{item.icon}</span>}
                      <span className="min-w-0 flex-1 truncate">{item.label}</span>
                      {item.shortcut && (
                        <span className="shrink-0 text-xs text-text-muted">{item.shortcut}</span>
                      )}
                      {item.checked !== undefined && (
                        <Check
                          className={clsx(
                            'size-3.5 shrink-0 text-accent',
                            !item.checked && 'invisible',
                          )}
                        />
                      )}
                    </button>
                  </div>
                ))}
              </div>
            );
            return hasWallpaper ? <div className="has-background-image">{content}</div> : content;
          })(),
          document.body,
        )}
    </div>
  );
}
