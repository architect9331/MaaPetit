import * as React from 'react';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TabRail } from '@/components/ui/TabRail';
import { resolveTabRailWheelTarget } from '@/components/ui/tabRailScroll';
import { makeWorkbenchDom } from './stubs/workbenchDom';

let dom: ReturnType<typeof makeWorkbenchDom>;
let root: Root;

beforeEach(async () => {
  dom = makeWorkbenchDom();
  vi.stubGlobal('React', React);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('document', dom.document);
  vi.stubGlobal('window', dom.document.defaultView);
  vi.stubGlobal('requestAnimationFrame', dom.scheduleFrame);
  vi.stubGlobal('cancelAnimationFrame', dom.cancelFrame);
  (dom.document.defaultView as unknown as {
    matchMedia: (query: string) => { matches: boolean };
  }).matchMedia = () => ({ matches: true });
  const container = dom.document.body.appendChild(dom.document.createElement('div'));
  const { createRoot } = await import('react-dom/client');
  root = createRoot(container as unknown as HTMLElement);
});

afterEach(async () => {
  await React.act(async () => root.unmount());
  vi.unstubAllGlobals();
});

async function render(element: React.ReactElement) {
  await React.act(async () => root.render(element));
  dom.flushFrames();
}

function wheelEvent(deltaY: number, ctrlKey = false) {
  return {
    type: 'wheel',
    deltaX: 0,
    deltaY,
    deltaMode: 0,
    ctrlKey,
    shiftKey: false,
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
  };
}

describe('TabRail wheel target resolution', () => {
  it('clamps targets and releases the wheel at the scroll edge', () => {
    expect(resolveTabRailWheelTarget(0, 120, 400)).toBe(120);
    expect(resolveTabRailWheelTarget(380, 120, 400)).toBe(400);
    expect(resolveTabRailWheelTarget(400, 120, 400)).toBeNull();
    expect(resolveTabRailWheelTarget(0, -120, 400)).toBeNull();
    expect(resolveTabRailWheelTarget(20, -120, 400)).toBe(0);
    expect(resolveTabRailWheelTarget(0, 0, 400)).toBeNull();
    expect(resolveTabRailWheelTarget(100, 120, 0)).toBeNull();
  });
});

describe('TabRail wheel and selection behavior', () => {
  it('scrolls the rail horizontally on a plain wheel event without selecting another tab', async () => {
    const onSelect = vi.fn();
    await render(
      React.createElement(TabRail, {
        ariaLabel: '测试标签',
        activeId: 'a',
        items: [
          { id: 'a', content: 'A' },
          { id: 'b', content: 'B' },
          { id: 'c', content: 'C' },
        ],
        onSelect,
      }),
    );

    const scroll = dom.document.body
      .elements('div')
      .find((el) => el.getAttribute('role') === 'tablist')!;
    Object.assign(scroll, { scrollWidth: 600, clientWidth: 200, scrollLeft: 0 });

    const event = wheelEvent(120);
    await React.act(async () => {
      scroll.dispatchEvent(event as never);
    });

    expect(event.defaultPrevented).toBe(true);
    expect(scroll.scrollLeft).toBe(120);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('does not consume a wheel event at the end of the scroll range', async () => {
    await render(
      React.createElement(TabRail, {
        ariaLabel: '测试标签',
        activeId: 'a',
        items: [
          { id: 'a', content: 'A' },
          { id: 'b', content: 'B' },
        ],
        onSelect: vi.fn(),
      }),
    );

    const scroll = dom.document.body
      .elements('div')
      .find((el) => el.getAttribute('role') === 'tablist')!;
    Object.assign(scroll, { scrollWidth: 600, clientWidth: 200, scrollLeft: 400 });

    const event = wheelEvent(120);
    await React.act(async () => {
      scroll.dispatchEvent(event as never);
    });

    expect(event.defaultPrevented).toBe(false);
    expect(scroll.scrollLeft).toBe(400);
  });

  it('leaves Ctrl+wheel zoom gestures to the browser', async () => {
    await render(
      React.createElement(TabRail, {
        ariaLabel: '测试标签',
        activeId: 'a',
        items: [
          { id: 'a', content: 'A' },
          { id: 'b', content: 'B' },
        ],
        onSelect: vi.fn(),
      }),
    );

    const scroll = dom.document.body
      .elements('div')
      .find((el) => el.getAttribute('role') === 'tablist')!;
    Object.assign(scroll, { scrollWidth: 600, clientWidth: 200, scrollLeft: 0 });

    const event = wheelEvent(120, true);
    await React.act(async () => {
      scroll.dispatchEvent(event as never);
    });

    expect(event.defaultPrevented).toBe(false);
    expect(scroll.scrollLeft).toBe(0);
  });

  it('still calls onSelect when clicking the active tab so pages can reset child views', async () => {
    const onSelect = vi.fn();
    await render(
      React.createElement(TabRail, {
        ariaLabel: '测试标签',
        activeId: 'a',
        items: [
          { id: 'a', content: 'A' },
          { id: 'b', content: 'B' },
        ],
        onSelect,
      }),
    );

    const activeTab = dom.document.body
      .elements('button')
      .find((el) => el.getAttribute('role') === 'tab' && el.textContent === 'A');
    await React.act(async () => {
      activeTab!.click();
    });

    expect(onSelect).toHaveBeenCalledWith('a');
  });

  it('moves keyboard selection across enabled tabs and skips disabled ones', async () => {
    const onSelect = vi.fn();
    await render(
      React.createElement(TabRail, {
        ariaLabel: '测试标签',
        activeId: 'a',
        items: [
          { id: 'a', content: 'A' },
          { id: 'b', content: 'B', disabled: true },
          { id: 'c', content: 'C' },
        ],
        onSelect,
      }),
    );

    const firstTab = dom.document.body
      .elements('button')
      .find((el) => el.getAttribute('role') === 'tab' && el.textContent === 'A');
    expect(firstTab).toBeDefined();

    const event = {
      type: 'keydown',
      key: 'ArrowRight',
      code: 'ArrowRight',
      keyCode: 39,
      which: 39,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation: vi.fn(),
    };
    await React.act(async () => {
      firstTab!.dispatchEvent(event as never);
    });

    expect(event.defaultPrevented).toBe(true);
    expect(onSelect).toHaveBeenCalledWith('c');
  });

  it('keeps editable-tab context menus separate from selection', async () => {
    const onSelect = vi.fn();
    const onContextMenu = vi.fn();
    await render(
      React.createElement(TabRail, {
        mode: 'editable',
        ariaLabel: '自动流',
        activeId: 'a',
        items: [
          { id: 'a', content: 'A' },
          { id: 'b', content: 'B' },
        ],
        onSelect,
        editable: {
          editing: null,
          closeLabel: '关闭',
          onContextMenu,
        },
      }),
    );

    const tab = dom.document.body
      .elements('div')
      .find((el) => el.getAttribute('role') === 'tab' && el.getAttribute('data-mp-tab-id') === 'b');
    expect(tab).toBeDefined();

    const event = {
      type: 'contextmenu',
      button: 2,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation: vi.fn(),
    };
    await React.act(async () => {
      tab!.dispatchEvent(event as never);
    });

    expect(event.defaultPrevented).toBe(true);
    expect(onContextMenu).toHaveBeenCalledTimes(1);
    expect(onContextMenu.mock.calls[0]?.[0]).toBe('b');
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('closes an editable tab from its close button without selecting it', async () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();
    await render(
      React.createElement(TabRail, {
        mode: 'editable',
        ariaLabel: '自动流',
        activeId: 'a',
        items: [
          {
            id: 'a',
            content: 'A',
            close: { canClose: true, isClosable: true },
          },
          { id: 'b', content: 'B' },
        ],
        onSelect,
        editable: {
          editing: null,
          closeLabel: '关闭',
          onClose,
        },
      }),
    );

    const closeButton = dom.document.body
      .elements('button')
      .find((el) => el.getAttribute('aria-label') === '关闭');
    expect(closeButton).toBeDefined();
    await React.act(async () => {
      closeButton!.click();
    });

    expect(onClose).toHaveBeenCalledWith('a');
    expect(onSelect).not.toHaveBeenCalled();
  });
});
