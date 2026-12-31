import { act, createElement } from 'react';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { OptionEditor } from '@/components/options/OptionEditor';
import { useAppStore } from '@/stores/appStore';
import { makeWorkbenchDom, WorkbenchEvent, type WorkbenchElement } from './stubs/workbenchDom';

let dom: ReturnType<typeof makeWorkbenchDom>;
let root: Root;
const commit = vi.fn();
const scroll = vi.fn();
const trigger = () => dom.document.body.elements('button').find(el => el.getAttribute('role') === 'combobox')!;
const input = () => dom.document.body.elements('input')[0];
const options = () => dom.document.body.elements('button').filter(el => el.getAttribute('role') === 'option');

beforeEach(async () => {
  commit.mockClear();
  scroll.mockClear();
  dom = makeWorkbenchDom();
  const { document } = dom;
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('document', document);
  vi.stubGlobal('window', Object.assign(document.defaultView, { innerWidth: 1024, innerHeight: 768 }));
  vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => '0px' }));
  // Supply only the layout and scrolling APIs used by the portaled menus.
  const create = document.createElement.bind(document);
  document.createElement = tag => {
    const element = create(tag);
    return Object.assign(element, {
      getBoundingClientRect: () => ({ left: 0, right: 300, top: 0, bottom: 32, width: 300 }),
      querySelector: (selector: string) => element.elements('button').find(row =>
        selector === `[data-index="${row.getAttribute('data-index')}"]`),
      scrollIntoView: () => scroll(element.getAttribute('id'), element.textContent),
    });
  };
  const { createRoot } = await import('react-dom/client');
  root = createRoot(document.body.appendChild(create('div')) as unknown as HTMLElement);
});

afterEach(async () => {
  await act(async () => root.unmount());
  useAppStore.setState(useAppStore.getInitialState(), true);
  vi.unstubAllGlobals();
});

async function render(names = ['5', '10', '20', '30', '50', 'custom']) {
  useAppStore.setState({
    projectInterface: {
      interface_version: 2, name: 'Test', controller: [], resource: [], task: [],
      option: { ShopBuy_Loops: { type: 'select', cases: names.map(name => ({ name })) } },
    },
    setTaskOptionValue: commit,
  });
  await act(async () => root.render(createElement(OptionEditor, {
    instanceId: 'flow', taskId: 'shop', optionKey: 'ShopBuy_Loops', value: { type: 'select', caseName: '20' },
  })));
}

async function press(target: WorkbenchElement, key: string, props: { isComposing?: boolean; keyCode?: number } = {}) {
  await act(async () => { target.dispatchEvent(Object.assign(new WorkbenchEvent('keydown', key), props)); });
}

async function search(query: string) {
  await act(async () => input().input(query));
}

function expectActive(name: string) {
  const row = options().find(option => option.textContent === name)!;
  expect(input().getAttribute('aria-activedescendant')).toBe(row.getAttribute('id'));
  expect(scroll).toHaveBeenLastCalledWith(row.getAttribute('id'), name);
}

it.each(['30', '99'])('restores the saved value after cancelling a search for %s', async query => {
  await render();
  await press(trigger(), 'Enter');
  await search(query);
  if (query === '99') {
    expect(options()).toHaveLength(0);
    expect(input().getAttribute('aria-activedescendant')).toBeNull();
    await press(input(), 'Enter');
  } else {
    expect(options()).toHaveLength(1);
    expectActive('30');
  }
  await press(input(), 'Escape');
  expect(dom.document.activeElement).toBe(trigger());
  expect(commit).not.toHaveBeenCalled();
  await press(trigger(), 'Enter');
  expect(input().value).toBe('');
  expectActive('20');
  await press(input(), 'Enter');
  expect(commit).toHaveBeenCalledExactlyOnceWith('flow', 'shop', 'ShopBuy_Loops', { type: 'select', caseName: '20' });
});

it('resets navigation on equal-sized searches and clearing, then reopens at the selection', async () => {
  await render(['5', '10', '15', '20', '25', '30', '35']);
  await press(trigger(), 'ArrowDown');
  expectActive('20');
  await search('1');
  await press(input(), 'ArrowDown');
  expectActive('15');
  await search('2');
  expectActive('20');
  await search('3');
  expectActive('30');
  await search('');
  expectActive('5');
  await search('3');
  await press(input(), 'Escape');
  await press(trigger(), 'Enter');
  expectActive('20');
});

it('commits the highlighted search result with Enter after IME composition finishes', async () => {
  await render();
  await press(trigger(), 'Enter');
  await search('0');
  await press(input(), 'Enter', { isComposing: true });
  await press(input(), 'Escape', { keyCode: 229 });
  expect(commit).not.toHaveBeenCalled();
  await press(input(), 'Home');
  expectActive('10');
  await press(input(), 'End');
  expectActive('50');
  await press(input(), 'Enter');
  expect(commit).toHaveBeenCalledExactlyOnceWith('flow', 'shop', 'ShopBuy_Loops', { type: 'select', caseName: '50' });
});

it('ignores stationary hover and follows keyboard and mouse navigation', async () => {
  await render();
  await act(async () => trigger().click());
  await press(input(), 'ArrowUp');
  await act(async () => { options()[0].dispatchEvent(new WorkbenchEvent('mouseover')); });
  expectActive('10');
  await act(async () => { options()[3].dispatchEvent(new WorkbenchEvent('mousemove')); });
  expectActive('30');
  await act(async () => options()[3].click());
  expect(commit).toHaveBeenCalledExactlyOnceWith('flow', 'shop', 'ShopBuy_Loops', { type: 'select', caseName: '30' });
});

it('uses the regular dropdown for four choices', async () => {
  await render(['5', '10', '20', '30']);
  await press(trigger(), 'Enter');
  expect(input()).toBeUndefined();
  expect(trigger().getAttribute('aria-activedescendant')).toBe(options()[2].getAttribute('id'));
  await press(trigger(), 'ArrowDown');
  await press(trigger(), 'Enter');
  expect(commit).toHaveBeenCalledExactlyOnceWith('flow', 'shop', 'ShopBuy_Loops', { type: 'select', caseName: '30' });
});
