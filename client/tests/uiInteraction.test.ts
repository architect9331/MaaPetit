import * as React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { makeWorkbenchDom, WorkbenchEvent } from './stubs/workbenchDom';
import { InlineNameEditor } from '@/components/listItemShared';
import { ResizeHandle } from '@/components/ui/ResizeHandle';
import { Segmented } from '@/components/ui/Segmented';
import { useModalFocusTrap } from '@/components/ui/Modal';
import { computeAnchoredPopoverStyle } from '@/components/shell/popoverPosition';

let dom: ReturnType<typeof makeWorkbenchDom>;
let root: import('react-dom/client').Root;

beforeEach(async () => {
  dom = makeWorkbenchDom();
  vi.stubGlobal('React', React);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('document', dom.document);
  vi.stubGlobal('window', dom.document.defaultView);
  vi.stubGlobal('requestAnimationFrame', dom.scheduleFrame);
  vi.stubGlobal('cancelAnimationFrame', dom.cancelFrame);
  const container = dom.document.body.appendChild(dom.document.createElement('div'));
  const { createRoot } = await import('react-dom/client');
  root = createRoot(container as unknown as HTMLElement);
});

afterEach(async () => {
  await React.act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it('keeps the full upward-opening panel within the top margin on a short screen', () => {
  Object.assign(window, { innerWidth: 1280, innerHeight: 480 });
  const rect = { left: 10, right: 170, top: 320, bottom: 352, width: 160 } as DOMRect;
  const pos = computeAnchoredPopoverStyle(rect, { estimatedHeight: 372, margin: 8 });
  expect(pos.bottom).toBe(100);
});

it('skips disabled tabs, wraps, and keeps toggle buttons independently reachable', async () => {
  const onChange = vi.fn();
  const options = ['a', 'b', 'c'].map(value => ({ value, label: value, disabled: value === 'b' }));
  const render = async (value: string, semantic: 'tabs' | 'toggle') => {
    await React.act(async () => root.render(React.createElement(Segmented, { options, value, semantic, onChange })));
  };
  await render('a', 'tabs');
  const [a, , c] = dom.document.body.elements('button');
  const press = async (target: typeof a, key: string) => {
    await React.act(async () => { target.dispatchEvent(new WorkbenchEvent('keydown', key)); });
  };
  expect(a.getAttribute('tabindex')).toBe('0');
  expect(c.getAttribute('tabindex')).toBe('-1');
  await press(a, 'ArrowRight');
  expect(onChange).toHaveBeenCalledWith('c');
  expect(dom.document.activeElement).toBe(c);
  await render('c', 'tabs');
  await press(c, 'ArrowRight');
  expect(onChange).toHaveBeenLastCalledWith('a');
  expect(dom.document.activeElement).toBe(a);
  await render('b', 'tabs');
  expect(a.getAttribute('tabindex')).toBe('0');
  await press(a, 'End');
  expect(dom.document.activeElement).toBe(c);
  await press(c, 'Home');
  expect(dom.document.activeElement).toBe(a);
  await render('a', 'toggle');
  onChange.mockClear();
  await press(a, 'ArrowRight');
  expect(onChange).not.toHaveBeenCalled();
  expect(c.getAttribute('tabindex')).toBeNull();
});

it('ignores composing Escape and excludes negative tab stops from dialog focus', async () => {
  const onEscape = vi.fn();
  function Dialog() {
    const containerRef = React.useRef<HTMLDivElement>(null);
    useModalFocusTrap({ containerRef, onEscape });
    return React.createElement('div', { ref: containerRef },
      React.createElement('button', { tabIndex: -1 }, 'skip'),
      React.createElement('button', null, 'first'));
  }
  await React.act(async () => root.render(React.createElement(Dialog)));
  for (const props of [{ isComposing: true }, { keyCode: 229 }]) {
    dom.document.dispatchEvent(Object.assign(new WorkbenchEvent('keydown', 'Escape'), props));
  }
  expect(onEscape).not.toHaveBeenCalled();
  expect(dom.document.activeElement.textContent).toBe('first');
  dom.document.escape();
  expect(onEscape).toHaveBeenCalledOnce();
});


it.each(['vertical', 'horizontal'] as const)('resizes the %s separator from the keyboard', async orientation => {
  const onChange = vi.fn();
  await React.act(async () => root.render(React.createElement(ResizeHandle, {
    orientation, onChange, value: 355, min: 160, max: 360, defaultValue: 256, label: 'size', hint: 'resize',
  })));
  const handle = dom.document.body.elements('div').find(el => el.getAttribute('role') === 'separator')!;
  expect(handle.getAttribute('aria-valuenow')).toBe('355');
  for (const [key, size] of [
    [orientation === 'vertical' ? 'ArrowRight' : 'ArrowUp', 360],
    [orientation === 'vertical' ? 'ArrowLeft' : 'ArrowDown', 345],
    ['Home', 160], ['End', 360],
  ] as const) {
    handle.dispatchEvent(new WorkbenchEvent('keydown', key));
    expect(onChange).toHaveBeenLastCalledWith(size, true);
  }
});

it('lets keyboard users reach cancel without saving the name on input blur', async () => {
  const onSave = vi.fn();
  const onCancel = vi.fn();
  await React.act(async () => root.render(React.createElement(InlineNameEditor, {
    value: 'name', onChange: vi.fn(), onSave, onCancel, placeholder: 'name',
  })));
  const [input] = dom.document.body.elements('input');
  const [save, cancel] = dom.document.body.elements('button');
  input.dispatchEvent(Object.assign(new WorkbenchEvent('keydown', 'Enter'), { isComposing: true }));
  input.dispatchEvent(Object.assign(new WorkbenchEvent('focusout'), { relatedTarget: save }));
  expect(onSave).not.toHaveBeenCalled();
  expect(cancel.getAttribute('aria-label')).toBeTruthy();
  cancel.click();
  expect(onCancel).toHaveBeenCalledOnce();
  save.click();
  expect(onSave).toHaveBeenCalledOnce();
});
