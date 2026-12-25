import type { CuisineInventory } from '@/records/cuisineRecordService';
import * as React from 'react';
import { createElement } from 'react';
import type { Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n, { setLanguage } from '@/i18n';
import { WorkbenchEvent, makeWorkbenchDom, type WorkbenchElement } from './stubs/workbenchDom';

import { AddStockItem, StockItemEditor, draftsChangeCounts, draftsToCounts, starSlots } from '@/components/items/CookingInventoryEdit';
import { CookingInventoryPanel } from '@/features/cooking/CookingInventoryPanel';
import { useCuisineRecordStore } from '@/records/cuisineRecordStore';
import { cookingItems } from '@/catalog/handbookCooking';

beforeEach(() => setLanguage('zh-CN'));

describe('inventory hand edits', () => {
  it('knows which ingredients have star levels', () => {
    expect(starSlots('41001')).toBe(3); // 三色锦鲤
    expect(starSlots('30161')).toBe(1); // 苹果
  });

  it('edits each star from 3 down to 1, like the read-only card, and can remove the ingredient', () => {
    const html = renderToStaticMarkup(createElement(StockItemEditor, { id: '41001', name: '三色锦鲤', counts: [3, 0, 1] }));
    const fields = [...html.matchAll(/<input[^>]*>/g)].map(([tag]) => [
      /data-stock-count="(\d)"/.exec(tag)?.[1],
      /value="(\d+)"/.exec(tag)?.[1],
    ]);
    expect(fields).toEqual([['3', '1'], ['2', '0'], ['1', '3']]);
    expect(html).toContain('data-stock-remove="41001"');
    const single = renderToStaticMarkup(createElement(StockItemEditor, { id: '30161', name: '苹果', counts: [12] }));
    expect(single.match(/data-stock-count/g)).toHaveLength(1);
    expect(single).toContain(i18n.t('cookingWorkbench.inventoryCount', { name: '苹果' }));
  });

  it('shows a count a partial scan carried over as a hint, not as a value', () => {
    const html = renderToStaticMarkup(
      createElement(StockItemEditor, { id: '41001', name: '三色锦鲤', counts: [0, 2, 0], carried: [4, 0, 0] }),
    );
    const one = [...html.matchAll(/<input[^>]*>/g)].map(([tag]) => tag).find((tag) => tag.includes('data-stock-count="1"'))!;
    expect(one).toContain('value=""');
    expect(one).toContain('placeholder="4"');
    expect(html).toContain('value="2"');
  });

  it('keeps a carried count when another level is edited, and writes nothing when nothing changed', () => {
    const counts = [0, 2, 0];
    const hints = [4, 0, 0];
    expect(draftsToCounts(['', '2', '0'], counts, hints)).toEqual([0, 2, 0]); // untouched: same as now, no write
    expect(draftsToCounts(['', '3', '0'], counts, hints)).toEqual([4, 3, 0]); // the 1-star level keeps its old count
    expect(draftsToCounts(['1', '2', '0'], counts, hints)).toEqual([1, 2, 0]);
    expect(draftsToCounts(['x', '2', '0'], counts, hints)).toBeNull();
    expect(draftsToCounts(['3', '1'], [3, 1])).toEqual([3, 1]);
  });

  it('counts a number typed into a carried level as a manual change, even 0', () => {
    const counts = [0, 2, 0];
    const hints = [4, 0, 0];
    expect(draftsChangeCounts(['', '2', '0'], [0, 2, 0], counts, hints)).toBe(false);
    expect(draftsChangeCounts(['0', '2', '0'], [0, 2, 0], counts, hints)).toBe(true);
    expect(draftsChangeCounts(['4', '2', '0'], [4, 2, 0], counts, hints)).toBe(true);
    expect(draftsChangeCounts(['', '3', '0'], [4, 3, 0], counts, hints)).toBe(true);
    expect(draftsChangeCounts(['3', '01'], [3, 1], [3, 1])).toBe(false);
  });

  it('offers manual entry when nothing has been scanned yet', () => {
    const html = renderToStaticMarkup(createElement(CookingInventoryPanel, { inventory: null }));
    expect(html).toContain('data-cooking-inventory="empty"');
    expect(html).toContain('data-stock-add-search');
    const loaded = renderToStaticMarkup(
      createElement(CookingInventoryPanel, { inventory: { items: { 41001: [1, 0, 0] }, source: 'manual', updated_at: null } }),
    );
    expect(loaded).toContain('data-cooking-inventory-edit="off"');
    expect(renderToStaticMarkup(createElement(AddStockItem, { inventory: null }))).toContain(i18n.t('cookingWorkbench.inventoryAdd'));
  });
});

describe('typing in the inventory tab', () => {
  let dom: ReturnType<typeof makeWorkbenchDom>;
  let root: Root | null = null;
  const saved: [string, number[] | null][] = [];

  beforeEach(async () => {
    dom = makeWorkbenchDom();
    saved.length = 0;
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('document', dom.document);
    vi.stubGlobal('window', dom.document.defaultView);
    useCuisineRecordStore.setState({
      setInventoryItem: async (id, counts) => {
        saved.push([id, counts]);
      },
    });
    const { createRoot } = await import('react-dom/client');
    root = createRoot(dom.document.body.appendChild(dom.document.createElement('div')) as unknown as HTMLElement);
  });

  afterEach(async () => {
    if (root) await React.act(async () => root!.unmount());
    useCuisineRecordStore.setState(useCuisineRecordStore.getInitialState(), true);
    root = null;
    vi.unstubAllGlobals();
  });

  const field = (stars: number) =>
    dom.document.body.elements('input').find((input) => input.getAttribute('data-stock-count') === String(stars))!;
  const type = async (input: WorkbenchElement, value: string) => {
    await React.act(async () => input.input(value));
    await React.act(async () => {
      input.dispatchEvent(new WorkbenchEvent('focusout'));
    });
  };

  it('sets a level that only has a carried count to 0 in one step', async () => {
    await React.act(async () =>
      root!.render(createElement(StockItemEditor, { id: '41001', name: '三色锦鲤', counts: [0, 2, 0], carried: [4, 0, 0] })),
    );
    await type(field(1), '0');
    expect(saved).toEqual([['41001', [0, 2, 0]]]);
  });

  it('confirms a carried count typed in as it is, and writes nothing when the fields are left alone', async () => {
    await React.act(async () =>
      root!.render(createElement(StockItemEditor, { id: '41001', name: '三色锦鲤', counts: [0, 2, 0], carried: [4, 0, 0] })),
    );
    await React.act(async () => {
      field(2).dispatchEvent(new WorkbenchEvent('focusout'));
    });
    await type(field(2), '2');
    expect(saved).toEqual([]);
    await type(field(1), '4');
    expect(saved).toEqual([['41001', [4, 2, 0]]]);
  });

  it('finds stock by pinyin and initials, and so does the add list', async () => {
    const inventory = { items: { 41001: [1, 0, 0], 30161: [3] }, source: 'manual' as const, updated_at: null };
    await React.act(async () => root!.render(createElement(CookingInventoryPanel, { inventory })));
    const search = dom.document.body
      .elements('input')
      .find((input) => input.getAttribute('placeholder') === i18n.t('cookingWorkbench.inventorySearch'))!;
    const shown = () => dom.document.body.elements().flatMap((element) => element.getAttribute('data-stock-item') ?? []);
    await React.act(async () => search.input('ssjl'));
    expect(shown()).toEqual(['41001']);
    await React.act(async () => search.input('pingguo'));
    expect(shown()).toEqual(['30161']);
    await React.act(async () => search.input('三色jl'));
    expect(shown()).toEqual(['41001']);

    await React.act(async () => root!.render(createElement(AddStockItem, { inventory })));
    const add = dom.document.body.elements('input').find((input) => input.getAttribute('data-stock-add-search') !== null)!;
    useCuisineRecordStore.setState({ view: { selected_key: 'default', active_key: null, accounts: [], record: {} } as never });
    await React.act(async () => add.input('ssjl'));
    const results = () => dom.document.body.elements().flatMap((element) => element.getAttribute('data-stock-add-result') ?? []);
    expect(results()).not.toContain('41001'); // 已经在库存里
    const tomato = Object.entries(cookingItems).find(([, item]) => item.name === '番茄')![0];
    await React.act(async () => add.input('fanq'));
    expect(results()).toContain(tomato);
  });
});

/** renderToStaticMarkup 会转义引号等字符 */
const escapeHtml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;');

const render = (inventory: CuisineInventory) => renderToStaticMarkup(createElement(CookingInventoryPanel, { inventory }));

describe('inventory panel', () => {
  it('localizes the displayed name even when the scanner only returned a name', () => {
    setLanguage('vi-VN');
    const html = render({
      items: { 41002: [1, 0, 0] },
      source: 'scan',
      updated_at: null,
      unresolved: [{ rank: 1, stars: 1, count: null, name: '鲑鱼' }],
    });
    expect(html).toContain('Cá Hồi Chinook');
    expect(html).not.toContain('鲑鱼');
  });


  it('shows an old record as before, with no notes', () => {
    const html = render({ items: { 41002: [1, 0, 2] }, source: 'scan', updated_at: null });
    expect(html).toContain('data-stock-item="41002"');
    expect(html).toContain('data-stock-state="counted"');
    expect(html).not.toContain('data-cooking-inventory-notes');
    expect(html).not.toContain('data-cooking-inventory-unresolved');
  });

  it('marks unread counts, levels outside the scan and unrecognized stacks apart', () => {
    const html = render({
      items: { 41002: [1, 0, 0] },
      source: 'scan',
      updated_at: '2026-12-18T08:00:00Z',
      coverage: 'partial',
      carried: { 41002: [0, 0, 4], 41006: [3] },
      carried_at: '2026-12-01T08:00:00Z',
      unresolved: [
        { rank: 0, stars: 2, count: null, material: '41002' },
        { rank: 1, stars: 1, count: 5 },
        { rank: 1, stars: 1, count: 5 },
        { rank: null, stars: 0, count: null },
      ],
    });
    expect(html).toContain('data-cooking-inventory-partial');
    expect(html).toContain(escapeHtml(i18n.t('cookingWorkbench.inventoryUnresolvedNote', { count: 4 })));
    expect(html).toContain('data-stock-level="unknown"'); // 41002 at 2 stars
    expect(html).toContain('data-stock-level="carried"'); // 41002 at 3 stars, 41006
    expect(html).toMatch(/data-stock-item="41006"[^>]*data-stock-state="carried"/);
    expect(html).toContain('data-stock-unresolved="1"');
    expect(html).toContain(i18n.t('cookingWorkbench.inventoryUnresolvedCells', { count: 2 }));
    expect(html).toContain('data-stock-unresolved="slot"');
  });
});
