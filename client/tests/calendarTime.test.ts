import { describe, expect, it, vi } from 'vitest';
import { monthGrid, nextMinute, shiftDay, shiftMonth, validReminder } from '@/utils/calendarTime';

describe('local reminder calendar', () => {
  it('uses Monday first and includes every day even in six-row months', () => {
    const grid = monthGrid('2026-03');
    expect(grid).toHaveLength(42);
    expect(grid[0]).toBe('2026-02-23');
    expect(grid[41]).toBe('2026-04-05');
    expect(monthGrid('2026-06')[0]).toBe('2026-06-01');
  });

  it('clamps month navigation and moves by calendar days', () => {
    expect(shiftMonth('2024-01-31', 1)).toBe('2024-02-29');
    expect(shiftMonth('2025-03-31', -1)).toBe('2025-02-28');
    expect(shiftDay('2026-12-31', 1)).toBe('2027-01-01');
    expect(shiftDay('2026-03-08', -1)).toBe('2026-03-07');
  });

  it('only accepts existing future local minutes', () => {
    const now = new Date(2026, 11, 31, 23, 59, 30).getTime();
    expect(nextMinute(now)).toBe('2027-01-01T00:00');
    expect(validReminder('2026-12-31T23:59', now)).toBe(false);
    expect(validReminder('2027-01-01T00:00', now)).toBe(true);
    expect(validReminder('2027-02-29T10:00', now)).toBe(false);
    expect(validReminder('', now)).toBe(false);
  });

  it('ignores defaultPrevented Tab events in useModalFocusTrap so portal pickers keep focus', async () => {
    const listeners: Record<string, ((event: unknown) => void)[]> = {};
    const focusBtn = vi.fn();
    const firstBtn = {
      focus: focusBtn,
      tabIndex: 0,
      matches: () => false,
      closest: () => null,
      hasAttribute: () => false,
      getAttribute: () => null,
      offsetParent: {},
      getClientRects: () => [{}],
    } as unknown as HTMLElement;
    const container = {
      contains: () => false,
      querySelectorAll: () => [firstBtn],
    } as unknown as HTMLElement;
    const prevDoc = globalThis.document;
    vi.stubGlobal('document', {
      activeElement: null,
      addEventListener: (type: string, fn: (e: unknown) => void) => {
        (listeners[type] ??= []).push(fn);
      },
      removeEventListener: vi.fn(),
    });
    const cleanups: (() => void)[] = [];
    vi.resetModules();
    vi.doMock('react', async (orig) => {
      const actual = await orig<typeof import('react')>();
      const runEffect = (fn: () => void | (() => void)) => {
        const cleanup = fn();
        if (typeof cleanup === 'function') cleanups.push(cleanup);
      };
      return {
        ...actual,
        useEffect: runEffect,
        useLayoutEffect: runEffect,
        useRef: (v: unknown) => ({ current: v }),
        useCallback: <T>(fn: T) => fn,
      };
    });
    try {
      const { useModalFocusTrap } = await import('@/components/ui/Modal');
      useModalFocusTrap({ active: true, containerRef: { current: container }, onEscape: vi.fn() });
      const handler = listeners.keydown?.[0];
      expect(handler).toBeTypeOf('function');
      focusBtn.mockClear();

      const preventedTab = { key: 'Tab', defaultPrevented: true, shiftKey: false, preventDefault: vi.fn(), stopPropagation: vi.fn() };
      handler(preventedTab);
      expect(preventedTab.preventDefault).not.toHaveBeenCalled();
      expect(focusBtn).not.toHaveBeenCalled();

      const normalTab = { key: 'Tab', defaultPrevented: false, shiftKey: false, preventDefault: vi.fn(), stopPropagation: vi.fn() };
      handler(normalTab);
      expect(normalTab.preventDefault).toHaveBeenCalledTimes(1);
      expect(focusBtn).toHaveBeenCalledTimes(1);
    } finally {
      while (cleanups.length > 0) cleanups.pop()?.();
      vi.doUnmock('react');
      vi.stubGlobal('document', prevDoc);
    }
  });
});
