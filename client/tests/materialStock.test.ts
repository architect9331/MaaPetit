import * as React from 'react';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  editBackpack: vi.fn(),
  fetchBackpack: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock('@/utils/backendApi', () => ({ apiGet: vi.fn() }));
vi.mock('@/utils/paths', () => ({ isTauri: () => false }));
vi.mock('../src/services/backpackService', () => ({
  editBackpack: mocks.editBackpack, fetchBackpack: mocks.fetchBackpack, saveBackpackScan: vi.fn(),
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
vi.mock('@/components/handbook/HandbookItemIcon', () => ({ HandbookItemIcon: () => null }));

import { MaterialStockPanel } from '@/components/living/MaterialStockPanel';
import type { BackpackSection } from '@/services/backpackService';
import type { CuisineInventory } from '@/services/cuisineRecordService';
import { loadBagShelves, setMaterialCount, useBag } from '@/services/bagService';
import { bagEntry, bagShelves, heldInBag } from '@/utils/bagLiving';
import { craftMaterials, craftStock } from '@/utils/craftMaterials';
import { furnitureCatalog } from '@/utils/furnitureCatalog';
import { getMaterialByName } from '@/utils/materialPrices';
import { makeWorkbenchDom, type WorkbenchElement } from './stubs/workbenchDom';

const idOf = (name: string) => String(getMaterialByName(name)!.id);
const [WOOD, ORE, GUM, BEETLE, FLOWER, FISH] = ['碎木', '陨星矿石', '树胶', '步甲虫', '白百合', '罗非鱼'].map(idOf);
const AT = '2026-12-22T07:00:00Z';
const LATER = '2026-12-22T09:00:00Z';
const section = (items: Record<string, number | null>, more: Partial<BackpackSection> = {}): BackpackSection =>
  ({ items, unknown: 0, source: 'scan', updated_at: AT, ...more });
const inventory = (items: Record<string, number[]>): CuisineInventory => ({ items, source: 'scan', updated_at: AT });
const view = (sections: Record<string, BackpackSection>, ingredients: CuisineInventory | null = null) =>
  ({ selected_key: 'default', active_key: null, sections, ingredients });
const show = (sections: Record<string, BackpackSection>, ingredients: CuisineInventory | null = null) =>
  useBag.setState({ shelves: bagShelves(sections, ingredients), ingredients });

beforeEach(() => {
  vi.clearAllMocks();
  useBag.setState({ busy: false, account: 'default', shelves: {}, ingredients: null, loadFailed: false });
});

describe('the materials of furniture', () => {
  const materials = craftMaterials(furnitureCatalog);

  it('are each listed once, wood and flowers and insects alike', () => {
    const ids = materials.map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(expect.arrayContaining([WOOD, ORE, BEETLE, FLOWER, FISH]));
    expect(materials.every(({ id }) => /^\d+$/.test(id))).toBe(true);
  });

  it('have the count of the backpack, and ingredients that of the cooking inventory', () => {
    const sections = { planting: section({ [WOOD]: 99 }, { unknown: 1, carried: { [ORE]: 4 }, carried_at: AT }), creatures: section({ [BEETLE]: null }) };
    const ingredients = inventory({ [FLOWER]: [51], [FISH]: [7, 2, 0] });
    const stock = craftStock(materials, bagShelves(sections, ingredients), ingredients);
    expect(stock.get(WOOD)!.levels.counts).toEqual([99]);
    expect(stock.get(ORE)).toEqual({ levels: { counts: [0], carried: [4], unknown: [false], unknownStars: false }, carriedAt: Date.parse(AT) });
    expect(stock.get(BEETLE)!.levels.unknown).toEqual([true]);
    expect(stock.get(FLOWER)!.levels.counts).toEqual([51]);
    expect(stock.get(FISH)!.levels.counts).toEqual([7, 2, 0]);
    expect(craftStock(materials, {}, null).get(FISH)!.levels.counts).toEqual([0, 0, 0]);
  });

  it('are known to be missing only after a look at the tab that would show them', () => {
    const planting = bagShelves({ planting: section({ [WOOD]: 1 }) });
    expect([WOOD, ORE, BEETLE].map((id) => heldInBag(planting, id))).toEqual([1, 0, null]);
    // What was filled in by hand says nothing about the rest.
    const byHand = bagShelves({ planting: section({ [WOOD]: 1 }, { source: 'manual', edited: { [WOOD]: LATER, [GUM]: LATER } }) });
    expect([WOOD, ORE, GUM].map((id) => heldInBag(byHand, id))).toEqual([1, null, 0]);
    // Nor does a tab with a cell that was not recognized, and a number from before is not what is there now.
    const doubtful = bagShelves({ planting: section({ [WOOD]: 1 }, { unknown: 1, carried: { [ORE]: 4 }, carried_at: AT, edited: { [GUM]: LATER } }) });
    expect([WOOD, ORE, GUM, idOf('原木')].map((id) => heldInBag(doubtful, id))).toEqual([1, null, 0, null]);
  });

  it('are none, not unknown, when an ingredient was set to 0 by hand', () => {
    const held = (stock: CuisineInventory, sections = {}) =>
      [FLOWER, FISH, idOf('草莓')].map((id) => heldInBag(bagShelves(sections, stock), id));
    const stock = inventory({ [FLOWER]: [0], [FISH]: [0, 0, 0] });
    expect(held(stock)).toEqual([0, 0, null]);
    expect(held(stock, { planting: section({}, { unknown: 1 }) })).toEqual([0, 0, null]);
    // A picker survey writes 0 for the levels it did not look at.
    expect(held({ ...stock, coverage: 'partial', unread_levels: { [FISH]: [2, 3] } })).toEqual([0, null, null]);
    // What was there before a scan that could not tell may still be there.
    expect(held({ ...stock, coverage: 'partial', carried: { [FLOWER]: [4] }, carried_at: AT })).toEqual([null, 0, null]);
  });

  it('tell a number entered by hand from a scanned one', () => {
    const { planting } = bagShelves({ planting: section({ [WOOD]: 5, [ORE]: 3 }, { edited: { [WOOD]: LATER } }) });
    expect(bagEntry(planting, WOOD)).toEqual({ count: 5, at: Date.parse(LATER), old: false, edited: true });
    expect(bagEntry(planting, ORE)).toEqual({ count: 3, at: Date.parse(AT), old: false });
  });
});

describe('changing a number', () => {
  it('writes ingredients by star level and everything else to its tab', async () => {
    mocks.editBackpack.mockImplementation(async () => view({ planting: section({ [WOOD]: 8 }) }));
    expect(await setMaterialCount(WOOD, [8])).toBe(true);
    expect(useBag.getState().shelves.planting?.counts).toEqual({ [WOOD]: 8 });
    await setMaterialCount(WOOD, [0]);
    await setMaterialCount(BEETLE, null);
    await setMaterialCount(FISH, [1, 0, 2]);
    await setMaterialCount(FISH, null);
    expect(mocks.editBackpack.mock.calls.map(([, changes]) => changes)).toEqual([
      { planting: { [WOOD]: 8 } }, { planting: { [WOOD]: null } }, { creatures: { [BEETLE]: null } }, { ingredients: { [FISH]: [1, 0, 2] } },
      { ingredients: { [FISH]: [0, 0, 0] } },
    ]);
  });

  it('is saved to the account on the page, and to none before one was read', async () => {
    mocks.fetchBackpack.mockResolvedValue({ ...view({ planting: section({ [WOOD]: 3 }) }), selected_key: 'CN:500000001', active_key: 'CN:500000001' });
    mocks.editBackpack.mockImplementation(async () => view({}));
    await loadBagShelves();
    await setMaterialCount(WOOD, [8]);
    expect(mocks.editBackpack.mock.calls[0][0]).toBe('CN:500000001');
    useBag.setState({ account: null });
    expect(await setMaterialCount(WOOD, [8])).toBe(false);
    expect(mocks.editBackpack).toHaveBeenCalledTimes(1);
  });

  it('says so when it was not saved', async () => {
    mocks.editBackpack.mockRejectedValue(new Error('disk'));
    show({ planting: section({ [WOOD]: 3 }) });
    expect(await setMaterialCount(WOOD, [8])).toBe(false);
    expect(useBag.getState().shelves.planting?.counts).toEqual({ [WOOD]: 3 });
    await vi.waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith('bag.saveFailed'));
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

  it('offers a scan or typing when nothing is known', async () => {
    await render();
    expect(all('data-material-stock')[0].getAttribute('data-material-stock')).toBe('empty');
    expect(all('data-testid').map((element) => element.getAttribute('data-testid'))).toContain('bag-scan-trigger');
    await React.act(async () => all('data-material-stock-fill')[0].click());
    expect(cards()).toHaveLength(craftMaterials(furnitureCatalog).length);
  });

  it('lists what is there, and everything while editing', async () => {
    show({ planting: section({ [WOOD]: 99 }, { unknown: 2 }) }, inventory({ [FLOWER]: [51], [idOf('草莓')]: [3] }));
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
