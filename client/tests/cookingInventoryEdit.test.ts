import * as React from 'react';
import { createElement } from 'react';
import type { Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n, { setLanguage } from '@/i18n';
import { inventoryOf, itemOfLevels, partlyKnown } from './stubs/inventory';
import { WorkbenchEvent, makeWorkbenchDom, type WorkbenchElement } from './stubs/workbenchDom';

const saved = vi.hoisted(() => [] as [string, EnteredCounts][]);
vi.mock('@/records/inventory/backpackStore', () => ({ setMaterialCount: async (id: string, counts: EnteredCounts) => { saved.push([id, counts]); return true; } }));

import { AddStockItem, StockItemEditor, draftsToCounts } from '@/components/items/StockEdit';
import { timeText } from '@/utils/uiText';
import { CookingInventoryPanel } from '@/features/cooking/CookingInventoryPanel';
import type { EnteredCounts, Inventory } from '@/records/inventory/inventory';
import { cookingItems } from '@/catalog/handbookCooking';

beforeEach(() => setLanguage('zh-CN'));
/** Nobody has looked at the ingredients yet, or typed one in */
const nothingKnown = partlyKnown({ 30104: [5] }, { updated_at: null });

describe('inventory hand edits', () => {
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

  it('leaves a level empty while its count is not known, with the earlier count or a ? as a hint', () => {
    const html = renderToStaticMarkup(
      createElement(StockItemEditor, { id: '41001', name: '三色锦鲤', counts: [null, 2, null], old: [4, 0, 0] }),
    );
    const fields = [...html.matchAll(/<input[^>]*>/g)].map(([tag]) => [
      /value="(\d*)"/.exec(tag)?.[1],
      /placeholder="([^"]*)"/.exec(tag)?.[1],
    ]);
    expect(fields).toEqual([['', '?'], ['2', undefined], ['', '4']]);
  });

  it('takes only the levels typed in, also a 0 where nothing was known', () => {
    const counts = [null, 2, 0];
    expect(draftsToCounts(['', '2', '0'], counts)).toEqual([null, null, null]);
    expect(draftsToCounts(['', '3', '0'], counts)).toEqual([null, 3, null]);
    expect(draftsToCounts(['0', '2', '0'], counts)).toEqual([0, null, null]);
    expect(draftsToCounts(['', '02', ' 0'], counts)).toEqual([null, null, null]);
    // What is no count, like a field that was emptied, takes nothing back and does not hold up the others.
    expect(draftsToCounts(['-1', '', '3'], counts)).toEqual([null, null, 3]);
  });

  it('offers manual entry when nothing has been scanned yet, and does not call ingredients that cannot be read none', () => {
    const html = renderToStaticMarkup(createElement(CookingInventoryPanel, { account: 'default', inventory: nothingKnown }));
    expect(html).toContain('data-cooking-inventory="empty"');
    expect(html).toContain('data-stock-add-search');
    expect(html).toContain(i18n.t('cookingWorkbench.inventoryEmptyTitle'));
    // What was typed in could not be saved then. A scan of the whole list at the stove takes their place
    const broken = renderToStaticMarkup(createElement(CookingInventoryPanel, { account: 'default', inventory: { ...nothingKnown, unreadable: ['ingredients'] } }));
    expect(broken).toContain('data-cooking-inventory-scan');
    expect([broken.includes('data-stock-add-search'), broken.includes(i18n.t('cookingWorkbench.inventoryEmptyTitle'))]).toEqual([false, false]);
    const loaded = renderToStaticMarkup(
      createElement(CookingInventoryPanel, { account: 'default', inventory: inventoryOf({ 41001: [1, 0, 0] }) }),
    );
    expect(loaded).toContain('data-cooking-inventory-edit="off"');
    expect(renderToStaticMarkup(createElement(AddStockItem, { inventory: nothingKnown }))).toContain(i18n.t('cookingWorkbench.inventoryAdd'));
  });
});

describe('typing in the inventory tab', () => {
  let dom: ReturnType<typeof makeWorkbenchDom>;
  let root: Root | null = null;

  beforeEach(async () => {
    dom = makeWorkbenchDom();
    saved.length = 0;
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('document', dom.document);
    vi.stubGlobal('window', dom.document.defaultView);
    const { createRoot } = await import('react-dom/client');
    root = createRoot(dom.document.body.appendChild(dom.document.createElement('div')) as unknown as HTMLElement);
  });

  afterEach(async () => {
    if (root) await React.act(async () => root!.unmount());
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

  const edit = (counts: (number | null)[], old = [0, 0, 0]) =>
    React.act(async () => root!.render(createElement(StockItemEditor, { id: '41001', name: '三色锦鲤', counts, old })));

  it('sets a level nobody knows to 0 in one step, and says nothing about the others', async () => {
    await edit([null, 2, null], [4, 0, 0]);
    await type(field(1), '0');
    await edit([0, 2, null]);
    await type(field(3), '0');
    expect(saved).toEqual([['41001', [0, null, null]], ['41001', [null, null, 0]]]);
  });

  it('corrects one level and leaves the unread one next to it unread', async () => {
    await edit([7, null, 0]);
    await type(field(1), '8');
    expect(saved).toEqual([['41001', [8, null, null]]]);
  });

  it('confirms a carried count typed in as it is, and writes nothing when the fields are left alone', async () => {
    await edit([null, 2, 0], [4, 0, 0]);
    await React.act(async () => {
      field(2).dispatchEvent(new WorkbenchEvent('focusout'));
    });
    await type(field(2), '2');
    await type(field(1), '');
    expect(saved).toEqual([]);
    await type(field(1), '4');
    expect(saved).toEqual([['41001', [4, null, null]]]);
  });

  it('keeps the level that is being typed when another one changes, and shows the change', async () => {
    await edit([1, 2, 3]);
    await type(field(3), '5');
    await React.act(async () => field(2).input('7'));
    await edit([4, 2, 5]); // the 5 was saved, and another page has made it four of the first
    expect([1, 2, 3].map((stars) => field(stars).value)).toEqual(['4', '7', '5']);
    await React.act(async () => {
      field(2).dispatchEvent(new WorkbenchEvent('focusout'));
    });
    expect(saved).toEqual([['41001', [null, null, 5]], ['41001', [null, 7, null]]]);
    await edit([4, 8, 5]); // once it was handed in it is shown as it was saved
    expect(field(2).value).toBe('8');
  });

  it('forgets what was half typed when the page shows another account, also one with the same number', async () => {
    const show = (account: string) => React.act(async () => root!.render(createElement(CookingInventoryPanel, { account, inventory: inventoryOf({ 41001: [3, 0, 0] }) })));
    await show('CN:500000001');
    await React.act(async () => dom.document.body.elements('button').find((button) => button.getAttribute('data-cooking-inventory-edit') !== null)!.click());
    await React.act(async () => field(1).input('12'));
    expect(field(1).value).toBe('12');
    await show('CN:500000002');
    expect([field(1).value, saved]).toEqual(['3', []]);
  });

  it('forgets the ingredient that was being added when the page shows another account', async () => {
    const element = (name: string) => dom.document.body.elements().find((found) => found.getAttribute(name) !== null);
    for (const inventory of [nothingKnown, inventoryOf({ 30161: [3] })]) {
      const show = (account: string) => React.act(async () => root!.render(createElement(CookingInventoryPanel, { account, inventory })));
      await show('CN:500000001');
      if (!element('data-stock-add-search')) await React.act(async () => element('data-cooking-inventory-edit')!.click());
      await React.act(async () => element('data-stock-add-search')!.input('ssjl'));
      await React.act(async () => element('data-stock-add-result')!.click());
      await type(field(1), '12');
      await show('CN:500000002');
      expect([element('data-stock-add-draft'), element('data-stock-add-search')!.value]).toEqual([undefined, '']);
    }
    expect(saved).toEqual([]);
  });

  it('adds an ingredient with the levels typed in, and the others are 0 only in a complete inventory', async () => {
    const add = async (inventory: Inventory) => {
      await React.act(async () => root!.render(createElement(AddStockItem, { inventory })));
      const element = (name: string, value?: string) =>
        dom.document.body.elements().find((found) => (value === undefined ? found.getAttribute(name) !== null : found.getAttribute(name) === value))!;
      await React.act(async () => element('data-stock-add-search').input('ssjl'));
      await React.act(async () => element('data-stock-add-result', '41001').click());
      const shown = [1, 2, 3].map((stars) => field(stars).value);
      await type(field(1), '5');
      await type(field(2), '-3');
      expect([field(1).value, field(2).value]).toEqual(['5', shown[1]]);
      await React.act(async () => element('data-stock-add-confirm').click());
      return shown;
    };
    expect(await add(nothingKnown)).toEqual(['', '', '']);
    expect(await add(inventoryOf())).toEqual(['0', '0', '0']);
    // A stack at the stove that nobody recognized may be this one.
    expect(await add(inventoryOf({}, { unknown: { 41001: [2] } }))).toEqual(['0', '', '0']);
    expect(saved).toEqual(Array.from({ length: 3 }, () => ['41001', [5, null, null]]));
  });

  it('finds stock by pinyin and initials, and so does the add list', async () => {
    const inventory = inventoryOf({ 41001: [1, 0, 0], 30161: [3] });
    await React.act(async () => root!.render(createElement(CookingInventoryPanel, { account: 'default', inventory })));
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

const render = (inventory: Inventory) => renderToStaticMarkup(createElement(CookingInventoryPanel, { account: 'default', inventory }));

describe('inventory panel', () => {
  it('localizes the displayed name even when the scanner only returned a name', () => {
    setLanguage('vi-VN');
    const html = render(inventoryOf({ 41002: [1, 0, 0] }, { unrecognized: [{ rank: 1, stars: 1, count: null, name: '鲑鱼' }], unread_stacks: 1 }));
    expect(html).toContain('Cá Hồi Chinook');
    expect(html).not.toContain('鲑鱼');
  });


  it('lists what is cooked with, and leaves the rest of the backpack to its own pages', () => {
    const [WOOD, CHAIR] = ['30104', '1128'];
    const html = render(inventoryOf({ 41002: [1, 0, 2], [WOOD]: [120], [CHAIR]: [{ old: 3, at: '2026-12-01T08:00:00Z' }] }, { complete: false }));
    expect([...html.matchAll(/data-stock-item="(\d+)"/g)].map(([, id]) => id)).toEqual(['41002']);
    expect(html).toContain(escapeHtml(i18n.t('cookingWorkbench.inventoryTitle', { count: 1 })));
    expect(html).toContain(escapeHtml(i18n.t('cookingWorkbench.inventoryPartialNoCarried')));
  });

  it('shows an old record as before, with no notes', () => {
    const html = render(inventoryOf({ 41002: [1, 0, 2] }));
    expect(html).toContain('data-stock-item="41002"');
    expect(html).toContain('data-stock-state="counted"');
    expect(html).not.toContain('data-cooking-inventory-notes');
    expect(html).not.toContain('data-cooking-inventory-unresolved');
  });

  it('says that nothing matches only to a search, not to an inventory of typed zeros', () => {
    const html = render(partlyKnown({ 30161: [0] }));
    expect(html).toContain('data-cooking-inventory-partial');
    expect(html).not.toContain(escapeHtml(i18n.t('cookingWorkbench.noMatch')));
  });

  it('does not show a level nobody looked at as 0', () => {
    const html = render(partlyKnown({ 41002: [8, null, null] }));
    expect(html.match(/data-stock-level="unread"/g)).toHaveLength(2);
    expect(html).not.toContain('×0');
  });

  it('marks unread counts, levels outside the scan and unrecognized stacks apart', () => {
    const html = render(partlyKnown({
      41002: [1, { unread: true }, { old: 4, at: '2026-12-10T08:00:00Z' }],
      41006: itemOfLevels({ old: 3, at: '2026-12-01T08:00:00Z' }),
    }, {
      unrecognized: [{ rank: 1, stars: 1, count: 5 }, { rank: 1, stars: 1, count: 5 }, { rank: null, stars: 0, count: null }],
      unread_stacks: 4,
    }));
    expect(html).toContain('data-cooking-inventory-partial');
    expect(html).toContain(escapeHtml(i18n.t('cookingWorkbench.inventoryUnresolvedNote', { count: 4 })));
    expect(html).toContain('data-stock-level="unknown"'); // 41002 at 2 stars
    expect(html).toContain('data-stock-level="carried"'); // 41002 at 3 stars, 41006
    // Every old number with its own time, and the note with that of the oldest.
    for (const at of ['2026-12-10T08:00:00Z', '2026-12-01T08:00:00Z']) {
      expect(html).toContain(escapeHtml(i18n.t('cookingWorkbench.inventoryCarried', { time: timeText(at) })));
    }
    expect(html).toContain(escapeHtml(i18n.t('cookingWorkbench.inventoryPartial', { time: timeText('2026-12-01T08:00:00Z') })));
    expect(html).toMatch(/data-stock-item="41006"[^>]*data-stock-state="carried"/);
    expect(html).toContain('data-stock-unresolved="1"');
    expect(html).toContain(i18n.t('cookingWorkbench.inventoryUnresolvedCells', { count: 2 }));
    expect(html).toContain('data-stock-unresolved="slot"');
  });
});
