import { renderToStaticMarkup } from 'react-dom/server';
import { TriStateCheckbox } from '@/components/ui/TriStateCheckbox';
import { TextInput } from '@/components/ui/FormControls';
import { guardDialogEntry, interpolateRect } from '@/utils/dialogMotion';
import { motionAllowed } from '@/utils/controlMotion';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeWorkbenchDom, WorkbenchEvent } from './stubs/workbenchDom';
import { InlineNameEditor } from '@/features/tasks/listItemShared';
import { ResizeHandle } from '@/components/ui/ResizeHandle';
import { Segmented } from '@/components/ui/Segmented';
import { useModalFocusTrap } from '@/components/ui/Modal';
import { computeAnchoredPopoverStyle } from '@/components/ui/popoverPosition';

describe('mounted controls', () => {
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
  it('leaves handled Tab events in the portal and traps unhandled Tab inside the dialog', async () => {
    function Dialog() {
      const containerRef = React.useRef<HTMLDivElement>(null);
      useModalFocusTrap({ containerRef, onEscape: () => {} });
      return React.createElement('div', { ref: containerRef }, React.createElement('button', null, 'first'));
    }
    await React.act(async () => root.render(React.createElement(Dialog)));
    const [first] = dom.document.body.elements('button');
    const picker = dom.document.body.appendChild(dom.document.createElement('button'));
    picker.focus();
    const handled = new WorkbenchEvent('keydown', 'Tab');
    handled.preventDefault();
    dom.document.dispatchEvent(handled);
    expect(dom.document.activeElement).toBe(picker);
    const tab = new WorkbenchEvent('keydown', 'Tab');
    dom.document.dispatchEvent(tab);
    expect(tab.defaultPrevented).toBe(true);
    expect(dom.document.activeElement).toBe(first);
  });
});

describe('dialog motion', () => {
  const source = { left: 780, top: 580, width: 40, height: 32 } as DOMRect;
  const panel = { left: 200, top: 140, width: 480, height: 300 } as DOMRect;

  it('starts and ends exactly at the control and panel bounds', () => {
    expect(interpolateRect(source, panel, 0)).toEqual({ x: 780, y: 580, width: 40, height: 32 });
    expect(interpolateRect(source, panel, 1)).toEqual({ x: 200, y: 140, width: 480, height: 300 });
  });

  it('retraces the same coordinates when interrupted', () => {
    expect(interpolateRect(source, panel, .25)).toEqual(interpolateRect(panel, source, .75));
  });

  it('does not start animations outside the browser', () => {
    expect(motionAllowed()).toBe(false);
  });

  it('blocks premature confirmation without losing Escape or Tab, then restores activation', () => {
    const panel = Object.assign(new EventTarget(), { dataset: {} as DOMStringMap });
    const release = guardDialogEntry(panel as HTMLElement);
    const key = (key: string) => panel.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key }));
    const click = () => panel.dispatchEvent(new Event('click', { cancelable: true }));
    expect(panel.dataset.mpEntering).toBe('true');
    expect(click()).toBe(false);
    expect(key('Enter')).toBe(false);
    expect(key(' ')).toBe(false);
    expect(key('Escape')).toBe(true);
    expect(key('Tab')).toBe(true);
    release();
    expect(panel.dataset.mpEntering).toBeUndefined();
    expect(key('Enter')).toBe(true);
    expect(click()).toBe(true);
  });
});

describe('workflow accessibility', () => {
  it.each([['off', 'false'], ['on', 'true'], ['once', 'mixed']] as const)(
    'names the %s checkbox and exposes its state',
    (state, checked) => {
      const html = renderToStaticMarkup(React.createElement(TriStateCheckbox, {
        state, title: 'Mail', onClick: () => {}, onToggleOnce: () => {},
      }));
      expect(html).toContain('aria-label="Mail"');
      expect(html).toContain(`aria-checked="${checked}"`);
      expect(html).toContain('aria-keyshortcuts="Shift+Space"');
    },
  );

  it('links an invalid field to both field and group feedback', () => {
    const html = renderToStaticMarkup(React.createElement(TextInput, {
      value: 'x', onChange: () => {}, ariaLabel: 'Timeout', hasError: true,
      describedBy: 'pattern minimum',
    }));
    expect(html).toContain('aria-label="Timeout"');
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain('aria-describedby="pattern minimum"');
  });
});
