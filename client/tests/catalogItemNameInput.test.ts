import * as React from 'react';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CatalogItemNameInput } from '@/components/aggregator/CatalogItemNameInput';
import { searchShopItemCatalog } from '@/services/aggregatorService';
import { makeWorkbenchDom, WorkbenchElement, WorkbenchEvent } from './stubs/workbenchDom';

vi.mock(import('@/services/aggregatorService'), async importOriginal => ({
  ...await importOriginal(),
  searchShopItemCatalog: vi.fn(),
}));

const search = vi.mocked(searchShopItemCatalog);
const entries = (...names: string[]) => names.map(itemName => ({ id: itemName, itemName }));
const selected = vi.fn();
let dom: ReturnType<typeof makeWorkbenchDom>;
let root: Root;
let name: WorkbenchElement;
let quantity: WorkbenchElement;
let secondName: WorkbenchElement;

function Row() {
  const [value, setValue] = React.useState('');
  return React.createElement(React.Fragment, null,
    React.createElement(CatalogItemNameInput, { value, onChange: setValue, onSelectCanonical: selected }),
    React.createElement('input', { type: 'number' }),
  );
}

beforeEach(async () => {
  vi.useFakeTimers();
  search.mockReset().mockResolvedValue(entries('abcOne', 'abcTwo'));
  selected.mockClear();
  dom = makeWorkbenchDom();
  vi.stubGlobal('React', React);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('document', dom.document);
  vi.stubGlobal('window', Object.assign(dom.document.defaultView, {
    innerWidth: 800, innerHeight: 600, getSelection: () => ({ anchorNode: null, focusNode: null }),
  }));
  vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => '0px' }));
  const container = dom.document.body.appendChild(dom.document.createElement('div'));
  const { createRoot } = await import('react-dom/client');
  root = createRoot(container as unknown as HTMLElement);
  await React.act(async () => root.render(React.createElement(React.Fragment, null,
    React.createElement(Row), React.createElement(Row),
  )));
  [name, quantity, secondName] = container.elements('input');
  for (const input of [name, secondName]) {
    Object.assign(input, {
      type: 'text', selectionStart: 0, selectionEnd: 0,
      getBoundingClientRect: () => ({ top: 100, bottom: 132, left: 20, right: 220, width: 200 }),
    });
  }
  await focus(name);
});

afterEach(async () => {
  await React.act(async () => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// The workbench DOM records focus but leaves focus events and Tab navigation to the test.
async function focus(next: WorkbenchElement) {
  await React.act(async () => {
    dom.document.activeElement.dispatchEvent(new WorkbenchEvent('focusout'));
    next.focus();
    next.dispatchEvent(new WorkbenchEvent('focusin'));
  });
}

async function press(key: string, props = {}) {
  const event = Object.assign(new WorkbenchEvent('keydown', key), props);
  await React.act(async () => { dom.document.activeElement.dispatchEvent(event); });
  return event;
}

async function type(value: string) {
  await React.act(async () => dom.document.activeElement.input(value));
}

async function debounce() {
  await React.act(async () => { await vi.advanceTimersByTimeAsync(200); });
}

function deferSearch() {
  let resolve!: (items: ReturnType<typeof entries>) => void;
  search.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  return async (item: string) => React.act(async () => resolve(entries(item)));
}

const lists = () => dom.document.body.elements('ul');
const options = () => dom.document.body.elements('li');

it('cancels the debounce when Tab moves to quantity and leaves Escape to the new field', async () => {
  await type('abc');
  expect((await press('Tab')).defaultPrevented).toBe(false);
  await focus(quantity);
  await debounce();
  expect(search).not.toHaveBeenCalled();
  expect(lists()).toHaveLength(0);
  expect((await press('Escape')).defaultPrevented).toBe(false);
  expect(dom.document.activeElement).toBe(quantity);
});

it.each(['Escape', 'outside click', 'blur and refocus'])('discards a pending response after %s', async action => {
  const finish = deferSearch();
  await type('abc');
  await debounce();
  if (action === 'Escape') {
    expect((await press('Escape')).defaultPrevented).toBe(true);
  } else if (action === 'outside click') {
    // An outside control can prevent the browser from moving focus on mousedown.
    await React.act(async () => { quantity.dispatchEvent(new WorkbenchEvent('mousedown')); });
  } else {
    await focus(quantity);
    await focus(name);
  }
  await finish('abcOne');
  expect(lists()).toHaveLength(0);
  expect(dom.document.activeElement).toBe(name);
});

it('ignores a late reply from another row and closes the current list on Escape', async () => {
  const finish = deferSearch();
  await type('abc');
  await debounce();
  await focus(secondName);
  await type('abc');
  await debounce();
  await finish('abcOld');
  expect(options().map(option => option.textContent)).toEqual(['abcOne', 'abcTwo']);
  await press('ArrowDown');
  expect((await press('Escape')).defaultPrevented).toBe(true);
  expect(lists()).toHaveLength(0);
  expect(secondName.getAttribute('aria-activedescendant')).toBeNull();
  expect(dom.document.activeElement).toBe(secondName);
});

it('invalidates the highlighted result immediately and ignores out-of-order responses', async () => {
  await type('abc');
  await debounce();
  await press('ArrowDown');
  expect(options()[0].getAttribute('aria-selected')).toBe('true');
  const finish = deferSearch();
  await type('abcz');
  expect((await press('Enter')).defaultPrevented).toBe(true);
  expect(name.value).toBe('abcz');
  expect(selected).not.toHaveBeenCalled();
  expect(lists()).toHaveLength(0);
  expect(name.getAttribute('aria-activedescendant')).toBeNull();
  await debounce();
  search.mockResolvedValueOnce(entries('abczzNew'));
  await type('abczz');
  await debounce();
  await finish('abczOld');
  expect(options().map(option => option.textContent)).toEqual(['abczzNew']);
});

it('blocks implicit form submission only during an active suggestion session', async () => {
  expect((await press('Enter')).defaultPrevented).toBe(false);
  const finish = deferSearch();
  await type('abc');
  expect((await press('Enter')).defaultPrevented).toBe(true);
  await debounce();
  expect((await press('Enter')).defaultPrevented).toBe(true);
  await finish('abcOne');
  expect(options()).toHaveLength(1);
  expect((await press('Enter')).defaultPrevented).toBe(true);
  expect(name.value).toBe('abc');
  expect(selected).not.toHaveBeenCalled();
  await press('Escape');
  expect((await press('Enter')).defaultPrevented).toBe(false);
});

it('keeps each row linked to its own list and accepts a click without moving focus or searching again', async () => {
  await type('abc');
  await debounce();
  const firstId = lists()[0].getAttribute('id');
  expect(firstId).toBeTruthy();
  expect(name.getAttribute('aria-controls')).toBe(firstId);
  await focus(secondName);
  expect(name.getAttribute('aria-expanded')).toBe('false');
  await type('abc');
  await debounce();
  expect(lists()).toHaveLength(1);
  expect(lists()[0].getAttribute('id')).not.toBe(firstId);
  expect(secondName.getAttribute('aria-controls')).toBe(lists()[0].getAttribute('id'));
  const button = options()[1].elements('button')[0];
  await React.act(async () => {
    expect(button.dispatchEvent(new WorkbenchEvent('mousedown'))).toBe(false);
    button.click();
  });
  await debounce();
  expect(selected).toHaveBeenCalledExactlyOnceWith('abcTwo', 'abcTwo');
  expect(name.value).toBe('abc');
  expect(secondName.value).toBe('abcTwo');
  expect(dom.document.activeElement).toBe(secondName);
  expect(search).toHaveBeenCalledTimes(2);
  expect(lists()).toHaveLength(0);
});

it('scrolls the active option into view and distinguishes IME confirmation from Enter', async () => {
  search.mockResolvedValueOnce(entries(...Array.from({ length: 10 }, (_, i) => 'abc' + i)));
  await type('abc');
  await debounce();
  const items = options().map(item => Object.assign(item, { scrollIntoView: vi.fn() }));
  expect(new Set(items.map(item => item.getAttribute('id'))).size).toBe(10);
  for (const [key, index] of [['ArrowUp', 9], ['ArrowDown', 0]] as const) {
    await press(key);
    expect(items[index].scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
    expect(items[index].getAttribute('id')).toBeTruthy();
    expect(name.getAttribute('aria-activedescendant')).toBe(items[index].getAttribute('id'));
  }
  expect((await press('Enter', { isComposing: true })).defaultPrevented).toBe(false);
  expect((await press('Enter', { keyCode: 229 })).defaultPrevented).toBe(false);
  expect(selected).not.toHaveBeenCalled();
  expect((await press('Enter')).defaultPrevented).toBe(true);
  expect(selected).toHaveBeenCalledExactlyOnceWith('abc0', 'abc0');
  expect((await press('Enter')).defaultPrevented).toBe(false);
  expect(name.getAttribute('aria-activedescendant')).toBeNull();
  expect(dom.document.activeElement).toBe(name);
});
