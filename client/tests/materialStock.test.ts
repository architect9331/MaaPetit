import * as React from 'react';
import stalePageEdits from '../../tests/fixtures/cooking/stale_page_edits.json';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  type: vi.fn(),
  read: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock('@/utils/backendApi', () => ({ apiGet: vi.fn() }));
vi.mock('@/utils/paths', () => ({ isTauri: () => false }));
vi.mock('@/utils/hostClient', async () => (await import('./stubs/accountRecord')).withRecords({
  read: () => mocks.read(), change: (_record, account, changes) => mocks.type(account, changes),
}));
vi.mock('sonner', () => ({ toast: mocks.toast }));
vi.mock('@/i18n', () => ({ default: { t: (key: string) => key }, uiLanguage: (language: string) => language }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}(${Object.entries(params).map(([k, v]) => `${k}=${String(v)}`).join(',')})` : key,
    i18n: { language: 'zh-CN', resolvedLanguage: 'zh-CN' },
  }),
}));
vi.mock('@/components/items/HandbookItemIcon', () => ({ HandbookItemIcon: () => null }));

import { MaterialStockPanel } from '@/features/furniture-clothing/MaterialStockPanel';
import { loadBackpack, setMaterialCount, useBackpack } from '@/records/inventory/backpackStore';
import { useBackpackScan } from '@/flows/backpackScan';
import { craftMaterials } from '@/catalog/craftMaterials';
import { heldCount, type EnteredCounts, type HostInventory } from '@/records/inventory/inventory';
import { furnitureCatalog } from '@/catalog/furnitureCatalog';
import { getMaterialByName } from '@/catalog/materialPrices';
import { forget, readRecord, toldRecord } from './stubs/accountRecord';
import { afterScans, AT, inventoryOf, partlyKnown, scanOf } from './stubs/inventory';
import { makeWorkbenchDom, WorkbenchEvent, type WorkbenchElement } from './stubs/workbenchDom';

const idOf = (name: string) => String(getMaterialByName(name)!.id);
const [WOOD, ORE, GUM, BEETLE, FLOWER, FISH] = ['碎木', '陨星矿石', '树胶', '步甲虫', '白百合', '罗非鱼'].map(idOf);
const typed = (count: number) => ({ count, sure: true, typed: true as const, at: AT });
const ME = 'CN:500000001';
const view = (inventory: HostInventory, more: { before_account?: boolean } = {}) => toldRecord(ME, { inventory, ...more });
const show = (inventory: HostInventory, accountKey = ME) => useBackpack.setState({ record: readRecord({ inventory }, { accountKey }) });
const held = (id: string) => heldCount(useBackpack.getState().record?.inventory ?? null, id);

beforeEach(() => {
  vi.clearAllMocks();
  forget(useBackpack);
});

describe('the materials of furniture', () => {
  const materials = craftMaterials(furnitureCatalog);

  it('are each listed once, wood and flowers and insects alike', () => {
    const ids = materials.map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(expect.arrayContaining([WOOD, ORE, BEETLE, FLOWER, FISH]));
    expect(materials.every(({ id }) => /^\d+$/.test(id))).toBe(true);
    // Not in the price table, which knows no event materials.
    expect(materials.find(({ name }) => name === '新春红包封面')).toMatchObject({ id: '30032', category: 'material' });
  });
});

describe('changing a number', () => {
  it('sends what was typed under its id, and shows what the host makes of it', async () => {
    mocks.type.mockImplementation(async () => view(afterScans({ planting: { [WOOD]: 8 } })));
    show(partlyKnown());
    expect(await setMaterialCount(WOOD, [8])).toBe(true);
    expect(held(WOOD)).toEqual({ known: 8, possible: 8 });
    await setMaterialCount(BEETLE, null);
    await setMaterialCount(FISH, [8, null, null]);
    expect(mocks.type.mock.calls.map(([, changes]) => changes)).toEqual([
      { [WOOD]: [8] }, { [BEETLE]: null }, { [FISH]: [8, null, null] },
    ]);
  });

  // What comes of these the host says: `numbers_typed_in_on_two_pages_that_were_not_read_again_both_stay` in `backpack.rs`
  it.each(stalePageEdits)('sends only what was typed in on two pages that show the same old numbers: $says', async ({ entered }) => {
    mocks.type.mockImplementation(async () => view(partlyKnown()));
    for (const none of [inventoryOf(), partlyKnown()]) {
      mocks.type.mockClear();
      for (const typedIn of entered) {
        show(none);
        for (const [id, counts] of Object.entries(typedIn) as [string, EnteredCounts][]) await setMaterialCount(id, counts);
      }
      expect(mocks.type.mock.calls.map(([, changes]) => changes)).toEqual(entered);
    }
  });

  it('is saved to the account on the page, and to none before one was read', async () => {
    expect(await setMaterialCount(WOOD, [8])).toBe(false);
    expect(mocks.type).not.toHaveBeenCalled();
    mocks.read.mockResolvedValue(view(afterScans({ planting: { [WOOD]: 3 } })));
    mocks.type.mockImplementation(async () => view(partlyKnown()));
    await loadBackpack();
    await setMaterialCount(WOOD, [8]);
    expect(mocks.type.mock.calls).toEqual([[ME, { [WOOD]: [8] }]]);
  });

  it('says so when it was not saved, and shows what is saved', async () => {
    mocks.type.mockRejectedValue(new Error('disk'));
    const stored = afterScans({ planting: { [WOOD]: 3 } });
    mocks.read.mockResolvedValue(view(stored));
    show(stored);
    expect(await setMaterialCount(WOOD, [8])).toBe(false);
    await vi.waitFor(() => expect(held(WOOD)).toEqual({ known: 3, possible: 3 }));
    await vi.waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith(expect.stringMatching(/^records\.unsaved/)));
  });
});

describe('the materials tab', () => {
  let dom: ReturnType<typeof makeWorkbenchDom>;
  let root: Root | null = null;
  beforeEach(async () => {
    dom = makeWorkbenchDom();
    vi.stubGlobal('window', dom.document.defaultView);
    vi.stubGlobal('document', dom.document);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const { createRoot } = await import('react-dom/client');
    root = createRoot(dom.document.body.appendChild(dom.document.createElement('div')) as unknown as HTMLElement);
  });
  afterEach(async () => {
    await React.act(async () => root?.unmount());
    vi.unstubAllGlobals();
  });
  const render = () => React.act(async () => root!.render(React.createElement(MaterialStockPanel, { catalog: furnitureCatalog })));
  const all = (attribute: string): WorkbenchElement[] =>
    ['div', 'section', 'button', 'span'].flatMap((tag) => dom.document.body.elements(tag)).filter((element) => element.getAttribute(attribute) !== null);
  const cards = () => all('data-stock-item').map((card) => card.getAttribute('data-stock-item'));

  it('offers a scan or typing when nothing is recorded, and no typing while nobody knows what is', async () => {
    await render();
    expect(all('data-material-stock')[0].getAttribute('data-material-stock')).toBe('empty');
    expect(all('data-testid').map((element) => element.getAttribute('data-testid'))).toContain('bag-scan-trigger');
    expect(all('data-material-stock-fill')).toEqual([]);
    await React.act(async () => show(partlyKnown()));
    await React.act(async () => all('data-material-stock-fill')[0].click());
    expect(cards()).toHaveLength(craftMaterials(furnitureCatalog).length);
  });

  it('says so when the numbers from before the account was known are not in this backpack', async () => {
    const text = async (more = {}) => {
      mocks.read.mockResolvedValue({ ...view(partlyKnown()), ...more });
      await React.act(async () => loadBackpack());
      await render();
      return dom.document.body.textContent;
    };
    expect(await text({ before_account: true })).toContain('materialStock.beforeAccount');
    expect(await text()).not.toContain('materialStock.beforeAccount');
    // The stove scan that found the account out has its flowers; the wood typed in before is still missing.
    expect(await text({ before_account: true, inventory: afterScans({}, { [FLOWER]: [5] }) })).toContain('materialStock.beforeAccount');
    expect(await text({ before_account: true, inventory: afterScans({ planting: { [WOOD]: 5 } }) })).not.toContain('materialStock.beforeAccount');
    expect(await text({ before_account: true, inventory: partlyKnown({ [WOOD]: [typed(0)] }) })).not.toContain('materialStock.beforeAccount');
  });

  it('keeps the window of the scan started here when the first numbers come in', async () => {
    const byTestId = (id: string) => all('data-testid').find((element) => element.getAttribute('data-testid') === id);
    await render();
    await React.act(async () => byTestId('bag-scan-trigger')!.click());
    expect(byTestId('bag-scan-dialog')).toBeDefined();
    await React.act(async () => {
      useBackpackScan.setState({ lines: ['扫描完成'] });
      show(afterScans({ planting: { [WOOD]: 99 } }));
    });
    expect(cards()).toEqual([WOOD]);
    expect(byTestId('bag-scan-dialog')!.textContent).toContain('扫描完成');
  });

  it('says that there is nothing only after a sure look at both tabs', async () => {
    const seen = async (inventory: HostInventory) => {
      show(inventory);
      await render();
      const text = dom.document.body.textContent;
      return [all('data-material-stock')[0].getAttribute('data-material-stock'), text.includes('materialStock.none'), text.includes('materialStock.emptyDesc')];
    };
    // The creature handbook scans only its own tab: wood and stone are on the other one.
    const creatures = afterScans({ creatures: {} });
    expect(await seen(creatures)).toEqual(['empty', false, true]);
    expect(await seen({ ...creatures, items: { [WOOD]: { levels: [typed(0)] } } })).toEqual(['empty', false, true]);
    expect(await seen({ ...creatures, looks: { ...creatures.looks, planting: scanOf({ unknown: 2 }) } })).toEqual(['empty', false, true]);
    expect(dom.document.body.textContent).toContain('bag.tabPlanting · bag.unknown(count=2)');
    const both = afterScans({ creatures: {}, planting: {} });
    expect(await seen(both)).toEqual(['loaded', true, false]);
    // A look at the stove since then left a stack open that may be such a flower
    expect(await seen({ ...both, unknown: { [FLOWER]: [0] } })).toEqual(['empty', false, true]);
  });

  it('asks for the numbers nobody knows, and keeps a typed 0', async () => {
    const creatures = afterScans({ creatures: {} });
    mocks.type.mockImplementation(async () => view({ ...creatures, items: { [GUM]: { levels: [typed(0)] } } }));
    show(creatures);
    await render();
    await React.act(async () => (all('data-cooking-inventory-edit')[0] ?? all('data-material-stock-fill')[0]).click());
    const field = (id: string) => all('data-stock-item').find((card) => card.getAttribute('data-stock-item') === id)!.elements('input')[0];
    expect([field(GUM).value, field(GUM).getAttribute('placeholder')]).toEqual(['', '?']);
    expect(field(BEETLE).value).toBe('0'); // the creatures were scanned, without a doubt
    await React.act(async () => field(GUM).input('0'));
    await React.act(async () => { field(GUM).dispatchEvent(new WorkbenchEvent('focusout')); });
    expect(mocks.type).toHaveBeenCalledWith(ME, { [GUM]: [0] });
    expect(field(GUM).value).toBe('0');
    expect(field(WOOD).value).toBe('');
  });

  it('forgets what was half typed when another account signs in, also one with the same number', async () => {
    show(partlyKnown({ [WOOD]: [99] }));
    await render();
    await React.act(async () => all('data-cooking-inventory-edit')[0].click());
    const field = () => all('data-stock-item').find((card) => card.getAttribute('data-stock-item') === WOOD)!.elements('input')[0];
    await React.act(async () => field().input('12'));
    expect(field().value).toBe('12');
    await React.act(async () => show(partlyKnown({ [WOOD]: [99] }), 'CN:500000002'));
    expect(field().value).toBe('99');
  });

  it('takes a click on the bin for none of it, one 0 for each star level', async () => {
    mocks.type.mockImplementation(async () => view(partlyKnown()));
    show(partlyKnown({ [WOOD]: [99], [FISH]: [5, 0, 1] }));
    await render();
    await React.act(async () => all('data-cooking-inventory-edit')[0].click());
    for (const id of [WOOD, FISH]) await React.act(async () => all('data-stock-remove').find((bin) => bin.getAttribute('data-stock-remove') === id)!.click());
    expect(mocks.type.mock.calls.map(([, changes]) => changes)).toEqual([{ [WOOD]: [0] }, { [FISH]: [0, 0, 0] }]);
  });

  it('lists what is there, and everything while editing', async () => {
    show(partlyKnown({ [WOOD]: [99], [FLOWER]: [51], [idOf('草莓')]: [3] }, { looks: { planting: scanOf({ unknown: 2 }) } }));
    await render();
    expect(cards()).toEqual([WOOD, FLOWER]); // strawberries make no furniture
    const text = dom.document.body.textContent;
    expect(text).toContain(`materialStock.held(count=2,total=${craftMaterials(furnitureCatalog).length})`);
    expect(text).toContain('bag.tabCreatures · materialStock.notScanned');
    expect(text).toContain('bag.tabPlanting · bag.unknown(count=2)');
    await React.act(async () => all('data-cooking-inventory-edit')[0].click());
    expect(cards()).toHaveLength(craftMaterials(furnitureCatalog).length);
  });
});
