import { useEffect, type KeyboardEvent, type RefObject } from 'react';

function enabledItems(menu: HTMLElement) {
  return Array.from(menu.querySelectorAll<HTMLButtonElement>('button[role^="menuitem"]:enabled'));
}

/** Portaled menus should leave Tab navigation in the trigger's document order. */
export function useMenuNavigation(
  visible: boolean,
  menuRef: RefObject<HTMLDivElement | null>,
  triggerRef: RefObject<HTMLButtonElement | null>,
  close: () => void,
) {
  useEffect(() => {
    const menu = menuRef.current;
    if (!visible || !menu) return;
    const items = enabledItems(menu);
    const selected = items.find(item => item.getAttribute('aria-checked') === 'true');
    (selected ?? items[0] ?? menu).focus();
  }, [visible, menuRef]);

  return (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Tab') {
      triggerRef.current?.focus();
      close();
      return;
    }
    const items = enabledItems(event.currentTarget);
    if (!items.length) return;
    const current = items.findIndex(item => item === document.activeElement);
    let next: number;
    switch (event.key) {
      case 'ArrowDown': next = (current + 1) % items.length; break;
      case 'ArrowUp': next = current <= 0 ? items.length - 1 : current - 1; break;
      case 'Home': next = 0; break;
      case 'End': next = items.length - 1; break;
      default: return;
    }
    event.preventDefault();
    items[next].focus();
  };
}
