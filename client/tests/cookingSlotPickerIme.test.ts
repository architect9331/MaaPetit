import { act, createElement } from 'react';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CookingSlotPicker } from '@/components/CookingSlotPicker';
import { getMaterialByName } from '@/utils/materialPrices';
import { makeWorkbenchDom, WorkbenchEvent, type WorkbenchElement } from './stubs/workbenchDom';

const apple = getMaterialByName('苹果')!;
const mango = getMaterialByName('芒果')!;
const imeEvents = [{ isComposing: true }, { isComposing: false, keyCode: 229 }];

describe.each(['desktop', 'mobile'])('CookingSlotPicker on %s', layout => {
  const onSelect = vi.fn();
  let dom: ReturnType<typeof makeWorkbenchDom>;
  let root: Root;
  let trigger: WorkbenchElement;
  let input: WorkbenchElement;

  beforeEach(async () => {
    onSelect.mockClear();
    dom = makeWorkbenchDom();
    const { document } = dom;
    const mobile = layout === 'mobile';
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('document', Object.assign(document, { getElementById: () => null }));
    vi.stubGlobal('window', Object.assign(document.defaultView, {
      innerWidth: mobile ? 390 : 1024, innerHeight: 768,
      matchMedia: () => Object.assign(new EventTarget(), { matches: mobile }),
    }));
    const container = document.createElement('div');
    document.body.appendChild(container);
    const { createRoot } = await import('react-dom/client');
    root = createRoot(container as unknown as HTMLElement);
    await act(async () => root.render(createElement(CookingSlotPicker, {
      slot: { accepts: ['any_fruit'], label: '任意水果', quality: 'normal', isCategory: true },
      candidates: [apple, mango], selectedId: apple.id, onSelect,
    })));
    [trigger] = container.elements('button');
    Object.assign(trigger, { getBoundingClientRect: () => ({ left: 20, top: 20, bottom: 52 }) });
    trigger.focus();
    await act(async () => trigger.click());
    [input] = document.body.elements('input');
    const dialog = document.body.elements().find(el => el.getAttribute('role') === 'dialog');
    expect(dialog?.contains(input) ?? false).toBe(mobile);
    expect(document.activeElement).toBe(input);
    await act(async () => input.input('mang'));
    expectActive(0);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  });

  function expectActive(index: number) {
    const options = dom.document.body.elements('button').filter(el => el.getAttribute('role') === 'option');
    expect(options).toHaveLength(2);
    expect(input.getAttribute('aria-activedescendant')).toBe(options[index].getAttribute('id'));
  }

  async function press(key: string, props: KeyboardEventInit = {}) {
    const event = Object.assign(new WorkbenchEvent('keydown', key), props);
    await act(async () => { dom.document.activeElement.dispatchEvent(event); });
    return event;
  }

  it.each(imeEvents)('keeps the selection on IME Enter (%o), then accepts a result', async ime => {
    const event = await press('Enter', ime);
    expect(onSelect).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
    expect(dom.document.activeElement).toBe(input);
    expectActive(0);
    await act(async () => input.input('芒'));
    await press('ArrowDown');
    expectActive(1);
    await press('Enter');
    expect(onSelect).toHaveBeenCalledExactlyOnceWith(mango.id);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  it.each(imeEvents)('does not commit a highlighted ingredient on IME Enter (%o)', async ime => {
    await press('ArrowDown');
    expectActive(1);
    await press('Enter', ime);
    expect(onSelect).not.toHaveBeenCalled();
    expectActive(1);
  });

  it.each(imeEvents)('leaves navigation to the IME (%o)', async ime => {
    for (const key of ['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'End']) {
      expect((await press(key, ime)).defaultPrevented).toBe(false);
      expectActive(0);
    }
    await press('ArrowUp');
    expectActive(1);
    expect((await press('Home', ime)).defaultPrevented).toBe(false);
    expectActive(1);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it.each(imeEvents)('keeps focus on IME Escape (%o), then closes on regular Escape', async ime => {
    const event = await press('Escape', ime);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(dom.document.activeElement).toBe(input);
    expect(event.defaultPrevented).toBe(false);
    expect(event.propagationStopped).toBe(false);
    await press('Escape');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(dom.document.activeElement).toBe(trigger);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('still clears a selection when the user explicitly chooses unspecified', async () => {
    await press('End');
    expectActive(1);
    await press('Home');
    expectActive(0);
    await press('Enter');
    expect(onSelect).toHaveBeenCalledExactlyOnceWith(null);
  });
});
