import * as React from 'react';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '@/i18n';
import { loadLivingEntries, type LivingEntry } from '@/catalog/livingLookup';
import { freshMarks } from './stubs/marks';
import { marksHost } from './stubs/marksHost';
import { makeWorkbenchDom, type WorkbenchElement } from './stubs/workbenchDom';

vi.mock('@/components/items/HandbookItemIcon', () => ({ HandbookItemIcon: () => null }));
vi.mock('@/utils/hostClient', async (original) => (await import('./stubs/marksHost')).withMarks(await original<object>()));

import { NeighborWorkbenchModal } from '@/features/neighbors/NeighborWorkbenchModal';
import { LivingPeekCard } from '@/components/items/LivingPeekCard';

let dom: ReturnType<typeof makeWorkbenchDom>;
let root: Root;
let store: Map<string, string>;
let entry: (name: string) => LivingEntry;

beforeEach(async () => {
  setLanguage('zh-CN');
  freshMarks();
  dom = makeWorkbenchDom();
  store = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
    removeItem: (key: string) => { store.delete(key); },
  });
  vi.stubGlobal('React', React);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('document', dom.document);
  vi.stubGlobal('window', dom.document.defaultView);
  vi.stubGlobal('requestAnimationFrame', dom.scheduleFrame);
  vi.stubGlobal('cancelAnimationFrame', dom.cancelFrame);
  const entries = await loadLivingEntries();
  entry = (name) => entries.get(name)!;
  const { createRoot } = await import('react-dom/client');
  root = createRoot(dom.document.body.appendChild(dom.document.createElement('div')) as unknown as HTMLElement);
});
afterEach(async () => {
  await React.act(async () => root.unmount());
  vi.unstubAllGlobals();
});

const render = (node: React.ReactNode) => React.act(async () => root.render(node));
const elements = () => dom.document.body.elements() as WorkbenchElement[];
const button = (text: string) =>
  elements().find((element) => element.tagName.toLowerCase() === 'button' && element.textContent.includes(text));
const click = (element: WorkbenchElement) => React.act(async () => element.click());
const peek = () => elements().find((element) => element.getAttribute('data-living-peek') !== null);

describe('the furniture and clothing card on the friends page', () => {
  it('finds every named gift and outfit in one of the two handbooks', () => {
    expect(entry('桃林侠风木人桩').catalog.id).toBe('furniture');
    expect(entry('红穗侠风挚友服').catalog.id).toBe('clothing');
  });

  it('says of a gift that it cannot be given, or that nobody knows, and nothing of the kind elsewhere', async () => {
    const giving = () => elements().find((element) => element.getAttribute('data-living-giving') !== null)?.textContent;
    const show = async (name: string, gift: boolean) => { await render(React.createElement(LivingPeekCard, { entry: entry(name), onClose: vi.fn(), gift })); return giving(); };
    expect([await show('花野栖居浴缸', true), await show('大型寄售架', true), await show('布艺小方凳', true)]).toEqual(['无法赠送', '不确定能否赠送', undefined]);
    expect(await show('花野栖居浴缸', false)).toBeUndefined();
  });

  it('says how to get the item and who sells it', async () => {
    const onSearchAggregator = vi.fn();
    await render(React.createElement(LivingPeekCard, { entry: entry('布艺小方凳'), onClose: vi.fn(), onSearchAggregator }));
    expect(peek()!.textContent).toContain('220 碎钱');
    await click(button('聚合站')!);
    expect(onSearchAggregator).toHaveBeenCalledWith('布艺小方凳', 'shop');
  });

  it('marks the item in the same place as the furniture page', async () => {
    const { item } = entry('布艺小方凳');
    marksHost.mark('furniture', ['1101']);
    await render(React.createElement(LivingPeekCard, { entry: entry('布艺小方凳'), onClose: vi.fn() }));
    expect(peek()!.textContent).toContain('未收集');
    await click(elements().find((element) => element.getAttribute('data-collect-icon') === 'no')!);
    expect(peek()!.textContent).toContain('已收集');
    expect(marksHost.marked('furniture')).toEqual(['1101', String(item.id)]);
  });

  it('says that an outfit bought through the aggregator is not the one to give', async () => {
    const onSearchAggregator = vi.fn();
    const outfit = [...(await loadLivingEntries()).values()].find(({ item }) => item.neighbor && item.glenn !== undefined)!;
    await render(React.createElement(LivingPeekCard, { entry: outfit, gift: true, onClose: vi.fn(), onSearchAggregator }));
    expect(peek()!.textContent).toContain('聚合站买到的是普通款，不能直接送友邻');
    await click(button('聚合站')!);
    expect(onSearchAggregator).toHaveBeenCalledWith(outfit.item.name, 'shop');
  });

  it('drops a gift and its parent tag when another neighbor is opened from a page jump', async () => {
    const page = (initialNeighborId: string, jumpSeq: number) => React.createElement(NeighborWorkbenchModal, {
      open: true, variant: 'page', onClose: vi.fn(), initialNeighborId, jumpSeq,
    });
    await render(page('manna', 1));
    await click(elements().find((element) => element.getAttribute('data-gift-tag') === '黑色')!);
    await click(button('公园长凳')!);
    expect(peek()).toBeDefined();
    await render(page('harpeno', 2));
    expect(Boolean(peek())).toBe(false);
    expect(elements().some((element) => element.getAttribute('data-gift-tag-peek'))).toBe(false);
    await render(page('manna', 3));
    expect(Boolean(peek())).toBe(false);
  });

  it('opens from a named gift, an outfit and a tag list, and goes back to where it was', async () => {
    const onSearchAggregator = vi.fn();
    await render(React.createElement(NeighborWorkbenchModal, {
      open: true, onClose: vi.fn(), initialNeighborId: 'manna', onSearchAggregator,
    }));
    await React.act(async () => { await loadLivingEntries(); });
    for (const name of ['桃林侠风木人桩', '红穗侠风挚友服']) {
      await click(button(`${name}`)!);
      expect(peek()!.getAttribute('data-living-peek')).toBe(String(entry(name).item.id));
      await click(peek()!.elements('button').find((element) => element.getAttribute('aria-label') === '关闭')!);
      expect(peek()).toBeUndefined();
    }
    // An outfit given as a gift is the version for neighbors. Shops sell the player's own, which is needed first.
    await click(elements().find((element) => element.getAttribute('data-gift-tag') === '拖鞋')!);
    await click(button('眠月拖鞋')!);
    expect(peek()!.textContent).toContain(`友邻衣橱 · ${entry('眠月拖鞋').item.neighborPrice} 友邻服饰币`);
    expect(peek()!.textContent).toContain('普通款未收集');
    expect(peek()!.textContent).toContain('先有普通款，友邻衣橱才会刷出友邻版；');
    expect(peek()!.elements('button').some((element) => element.getAttribute('data-shop-search') !== null)).toBe(false); // from the TV shop
    expect(button('简单人字拖')).toBeUndefined();
    for (const mark of ['data-living-peek', 'data-gift-tag-peek']) {
      await click(elements().find((element) => element.getAttribute(mark) !== null)!.elements('button')
        .find((element) => element.getAttribute('aria-label') === '关闭')!);
    }
    await click(elements().find((element) => element.getAttribute('data-gift-tag') === '黑色')!);
    expect(button('公园长凳')!.textContent).toContain('›');
    await click(button('公园长凳')!);
    expect(peek()).toBeDefined();
    await click(peek()!.elements('button').find((element) => element.getAttribute('aria-label') === '关闭')!);
    expect(peek()).toBeUndefined();
    expect(elements().some((element) => element.getAttribute('data-gift-tag-peek') === '黑色')).toBe(true);
  });
});
