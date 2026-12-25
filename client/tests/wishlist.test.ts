import * as React from 'react';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SelectDropdownProps } from '@/components/ui/SelectDropdown';
import type { Wish, WishChanges } from '@/services/wishlistService';
import { makeWorkbenchDom, type WorkbenchElement } from './stubs/workbenchDom';

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('sonner', () => ({ toast }));
const disk = vi.hoisted(() => ({ wishes: {} as Record<string, Wish>, fail: false, writes: [] as unknown[] }));
vi.mock('@/services/hostClient', async (original) => ({ ...await original<object>(), watchJournal: () => () => {} }));
vi.mock('@/services/wishlistService', () => ({
  fetchWishlist: async () => ({ account_key: 'CN:1', wishes: structuredClone(disk.wishes) }),
  updateWishlist: async (key: string, changes: WishChanges) => {
    if (disk.fail) throw new Error('磁盘已满');
    disk.writes.push([key, changes]);
    for (const [id, change] of Object.entries(changes)) {
      if (change) disk.wishes[id] = change;
      else delete disk.wishes[id];
    }
    return { account_key: key, wishes: structuredClone(disk.wishes) };
  },
}));
vi.mock('react-i18next', async (original) => ({
  ...await original<object>(),
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}(${Object.entries(params).map(([k, v]) => `${k}=${String(v)}`).join(',')})` : key,
    i18n: { language: 'zh-CN', resolvedLanguage: 'zh-CN' },
  }),
}));
vi.mock('@/components/handbook/HandbookItemIcon', () => ({ HandbookItemIcon: () => null }));
vi.mock('@/components/handbook/AlbumControls', () => ({ AlbumControls: () => null }));
vi.mock('@/components/ui/PageFrame', async (original) => ({
  ...await original<object>(),
  PageHeaderTabs: ({ items, onSelect }: { items: { id: string; content: React.ReactNode }[]; onSelect: (id: string) => void }) =>
    items.map(({ id, content }) => React.createElement('button', { key: id, 'data-tab': id, onClick: () => onSelect(id) }, content)),
}));
vi.mock('@/components/ui/SelectDropdown', () => ({
  SelectDropdown: ({ ariaLabel, options, onChange }: SelectDropdownProps) =>
    React.createElement('div', { 'data-select': ariaLabel }, options.map((option) =>
      React.createElement('button', { key: option.value, 'data-option': option.value, onClick: () => onChange(option.value) }, option.label))),
}));

import { ClothingWorkbenchModal } from '@/components/ClothingWorkbenchModal';
import { FurnitureWorkbenchModal } from '@/components/FurnitureWorkbenchModal';
import { removeWishes, useWishlistStore } from '@/stores/wishlistStore';
import { furnitureCatalog } from '@/utils/furnitureCatalog';
import { clothingCatalog } from '@/utils/clothingCatalog';
import { groupWishes, wishMaterials, wishPrices } from '@/utils/wishlist';

const byName = (name: string) => furnitureCatalog.items.find((item) => item.name === name)!;
const id = (name: string) => String(byName(name).id);
const BENCH = '公园长凳'; // the shop sells it
const POST = '桃林侠风木人桩'; // crafted from 树胶 ×3 and 碎木 ×10
const BOTH = '旷野木栅栏'; // crafted or bought
const store = () => useWishlistStore.getState();

beforeEach(() => {
  disk.wishes = {};
  disk.fail = false;
  disk.writes = [];
  useWishlistStore.setState({ accountKey: null, wishes: {}, failed: false });
});

describe('the sums of the wishlist', () => {
  it('splits the pieces by how to get them and adds up materials and coins', () => {
    const groups = groupWishes(furnitureCatalog, {
      [id(BENCH)]: { count: 3 }, [id(POST)]: { count: 2 }, [id(BOTH)]: { count: 1 }, 999999999: { count: 1 },
    });
    expect(groups.glenn.map((row) => row.item.name)).toEqual([BENCH]);
    expect(groups.craft.map((row) => row.item.name).sort()).toEqual([BOTH, POST].sort());
    expect(wishPrices('glenn', groups.glenn)).toEqual([{ currency: '碎钱', amount: 900 }]);
    expect(wishPrices('craft', groups.craft)).toEqual([]);
    const post = wishMaterials(furnitureCatalog, groups.craft.filter((row) => row.item.name === POST));
    expect(post).toEqual([{ name: '碎木', count: 20 }, { name: '树胶', count: 6 }]);
    const bought = groupWishes(furnitureCatalog, { [id(BOTH)]: { count: 1, way: 'glenn' } });
    expect([bought.craft.length, bought.glenn.length]).toEqual([0, 1]);
  });

  it('adds up what is bought elsewhere by currency', () => {
    const priced = (currency: string) => clothingCatalog.items.find((item) => item.currency === currency)!;
    const [footprints, stars] = [priced('络米足迹'), priced('小星线')];
    const { other } = groupWishes(clothingCatalog, { [footprints.id]: { count: 2 }, [stars.id]: { count: 1 } });
    expect(wishPrices('other', other)).toHaveLength(2);
    expect(wishPrices('other', other)).toEqual(expect.arrayContaining([
      { currency: '络米足迹', amount: footprints.price! * 2 }, { currency: '小星线', amount: stars.price! },
    ]));
  });

  it('can keep furniture and clothing in one list, since they share no id', () => {
    expect([...clothingCatalog.ids].filter((itemId) => furnitureCatalog.ids.has(itemId))).toEqual([]);
  });
});

describe('saving the wishlist', () => {
  it('shows a change at once and writes quick changes in order to the account it was read from', async () => {
    await store().load();
    const first = store().change({ 1: { count: 1 } });
    const second = store().change({ 1: { count: 2 } });
    expect(store().wishes).toEqual({ 1: { count: 2 } });
    await store().load(); // a reload in between must not bring the old list back
    await Promise.all([first, second]);
    expect(disk.writes).toEqual([['CN:1', { 1: { count: 1 } }], ['CN:1', { 1: { count: 2 } }]]);
    expect(store()).toMatchObject({ wishes: { 1: { count: 2 } }, failed: false });
  });

  it('goes back to what is saved when a write fails, and changes nothing before the list was read', async () => {
    await store().change({ 1: { count: 1 } });
    expect([store().wishes, disk.writes]).toEqual([{}, []]);
    disk.wishes = { 1: { count: 4 } };
    await store().load();
    disk.fail = true;
    await store().change({ 1: null });
    expect(store()).toMatchObject({ wishes: { 1: { count: 4 } }, failed: true });
  });

  it('forgets the failure as soon as a later write is saved', async () => {
    await store().load();
    disk.fail = true;
    await store().change({ 1: { count: 1 } });
    expect(store().failed).toBe(true);
    disk.fail = false;
    await store().change({ 1: { count: 2 } }); // no wishlist-changed event arrives here
    expect(store()).toMatchObject({ wishes: { 1: { count: 2 } }, failed: false });
  });
});

describe('the furniture and clothing pages', () => {
  let dom: ReturnType<typeof makeWorkbenchDom>;
  let root: Root;
  const onSearchAggregator = vi.fn();

  beforeEach(async () => {
    dom = makeWorkbenchDom();
    onSearchAggregator.mockClear();
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('document', dom.document);
    vi.stubGlobal('window', dom.document.defaultView);
    vi.stubGlobal('requestAnimationFrame', dom.scheduleFrame);
    vi.stubGlobal('cancelAnimationFrame', dom.cancelFrame);
    const { createRoot } = await import('react-dom/client');
    root = createRoot(dom.document.body.appendChild(dom.document.createElement('div')) as unknown as HTMLElement);
  });
  afterEach(async () => {
    await React.act(async () => root.unmount());
    vi.unstubAllGlobals();
  });

  const elements = () => dom.document.body.elements() as WorkbenchElement[];
  const at = (name: string, value?: string) =>
    elements().find((element) => element.getAttribute(name) !== null && (value === undefined || element.getAttribute(name) === value))!;
  const inside = (element: WorkbenchElement, name: string) =>
    element.elements('button').find((button) => button.getAttribute(name) !== null);
  const click = (element: WorkbenchElement) => React.act(async () => element.click());
  const show = (page: typeof FurnitureWorkbenchModal) =>
    React.act(async () => root.render(React.createElement(page, { open: true, variant: 'page', onClose: vi.fn(), onSearchAggregator })));

  it('wants a piece and looks for a seller right on the card', async () => {
    await show(FurnitureWorkbenchModal);
    const shopCard = () => elements().find((element) =>
      element.getAttribute('data-living-card') !== null && inside(element, 'data-shop-search'))!;
    const wanted = shopCard().getAttribute('data-living-card')!;
    await click(inside(shopCard(), 'data-shop-search')!);
    expect(onSearchAggregator).toHaveBeenCalledWith(furnitureCatalog.byId.get(wanted)!.name, 'shop');
    await click(inside(shopCard(), 'data-wish')!);
    expect(disk.wishes).toEqual({ [wanted]: { count: 1 } });
    expect(inside(shopCard(), 'data-wish')!.getAttribute('aria-pressed')).toBe('true');
    expect(at('data-tab', 'wishlist').textContent).toBe('handbook.living.wishTab(1)');
    await click(inside(shopCard(), 'data-wish')!);
    expect(disk.wishes).toEqual({});
  });

  it('gives clothing a wishlist of its own, saved together with the furniture', async () => {
    const coat = clothingCatalog.items.find((item) => item.currency === '络米足迹')!;
    disk.wishes = { [id(BENCH)]: { count: 2 }, [coat.id]: { count: 1 } };
    await show(ClothingWorkbenchModal);
    expect(at('data-shop-search')).toBeDefined();
    expect(at('data-tab', 'wishlist').textContent).toBe('handbook.living.wishTab(1)');
    await click(at('data-tab', 'wishlist'));
    expect(at('data-wish-row', String(coat.id))).toBeDefined();
    expect(at('data-wish-row', id(BENCH))).toBeUndefined();
    expect(at('data-wish-total', 'other').textContent).toContain(`${coat.price} 络米足迹`);
    await click(at('data-tab', 'browse'));
    await click(at('data-wish', '0'));
    expect(Object.keys(disk.wishes)).toHaveLength(3);
    expect(disk.wishes[id(BENCH)]).toEqual({ count: 2 });
  });

  it('lists the wishes with their totals, and changes the way, the count and what is on it', async () => {
    disk.wishes = { [id(BENCH)]: { count: 2 }, [id(POST)]: { count: 1 }, [id(BOTH)]: { count: 1 } };
    await show(FurnitureWorkbenchModal);
    await click(at('data-tab', 'wishlist'));
    expect(at('data-wish-total', 'glenn').textContent).toContain('price=600');
    expect(at('data-wish-materials').textContent).toContain('碎木');
    expect(at('data-wish-section', 'other')).toBeUndefined();
    await click(at('data-option', 'glenn'));
    expect(disk.wishes[id(BOTH)]).toEqual({ count: 1, way: 'glenn' });
    const row = () => at('data-wish-row', id(BOTH));
    const labelled = (text: string) => row().elements('button').find((button) => button.getAttribute('aria-label')?.startsWith(text))!;
    await click(labelled('cropWorkbench.increaseCount'));
    expect(disk.wishes[id(BOTH)]).toEqual({ count: 2, way: 'glenn' });
    await click(labelled('handbook.living.wishRemove'));
    expect(row()).toBeUndefined();
    expect(Object.keys(disk.wishes).sort()).toEqual([id(BENCH), id(POST)].sort());
  });

  it('removes what is already collected in one go', async () => {
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => (key === furnitureCatalog.progressKey ? JSON.stringify([id(BENCH)]) : null),
      setItem: () => {}, removeItem: () => {},
    });
    disk.wishes = { [id(BENCH)]: { count: 2 }, [id(POST)]: { count: 1 } };
    await show(FurnitureWorkbenchModal);
    await click(at('data-tab', 'wishlist'));
    await click(at('data-wish-remove-owned'));
    expect(disk.wishes).toEqual({ [id(POST)]: { count: 1 } });
    expect(at('data-wish-remove-owned')).toBeUndefined();

    // Undo puts it back as it was; a second click does nothing.
    const { action, duration } = toast.success.mock.lastCall![1];
    expect(duration).toBe(8000);
    await React.act(async () => action.onClick());
    expect(disk.wishes).toEqual({ [id(BENCH)]: { count: 2 }, [id(POST)]: { count: 1 } });
    const writes = disk.writes.length;
    await React.act(async () => action.onClick());
    expect(disk.writes).toHaveLength(writes);
  });

  it('undoes for the account the wishes came from, and leaves what was added since', async () => {
    disk.wishes = { [id(BENCH)]: { count: 2 }, [id(POST)]: { count: 1 } };
    await store().load();
    const undo = removeWishes([id(BENCH), id(POST)]);
    await store().change({ [id(POST)]: { count: 9 } });
    undo();
    await vi.waitFor(() => expect(disk.wishes).toEqual({ [id(BENCH)]: { count: 2 }, [id(POST)]: { count: 9 } }));
    const later = removeWishes([id(BENCH)]);
    useWishlistStore.setState({ accountKey: 'CN:2' });
    later();
    await vi.waitFor(() => expect(disk.writes.at(-1)).toEqual(['CN:1', { [id(BENCH)]: { count: 2 } }]));
  });
});
