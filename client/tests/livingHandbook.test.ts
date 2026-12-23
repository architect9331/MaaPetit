import * as React from 'react';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clothingCatalog } from '@/utils/clothingCatalog';
import { furnitureCatalog } from '@/utils/furnitureCatalog';
import type { LivingCatalog, LivingItem } from '@/utils/livingCatalog';
import { makeWorkbenchDom, type WorkbenchElement } from './stubs/workbenchDom';

/** What useDeferredValue still gives, when set. */
const lag = vi.hoisted(() => ({ shown: undefined as string | undefined }));
const toastMock = vi.hoisted(() => Object.assign(vi.fn(), { dismiss: vi.fn() }));
vi.mock('sonner', () => ({ toast: toastMock }));
/** The filters, by label: their menus need a real page to open. */
const dropdowns = vi.hoisted(() => new Map<string, { value: string; onChange: (value: string) => void }>());
vi.mock('@/components/ui/SelectDropdown', async (original) => ({
  ...(await original<object>()),
  SelectDropdown: (props: { ariaLabel: string; value: string; onChange: (value: string) => void }) => {
    dropdowns.set(props.ariaLabel, props);
    return null;
  },
}));
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  useDeferredValue: (value: unknown) => lag.shown ?? value,
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}(${Object.entries(params).map(([k, v]) => `${k}=${String(v)}`).join(',')})` : key,
    i18n: { language: 'zh-CN', resolvedLanguage: 'zh-CN' },
  }),
}));
vi.mock('@/services/backpackService', () => ({
  fetchBackpack: async () => ({ selected_key: 'default', active_key: null, sections: {} }),
}));
vi.mock('@/services/hostClient', async (original) => ({
  ...(await original<typeof import('@/services/hostClient')>()),
  watchJournal: () => () => undefined,
}));
vi.mock('@/components/handbook/HandbookItemIcon', () => ({ HandbookItemIcon: () => null }));

import { LivingCard } from '@/components/living/LivingCard';
import { LivingHandbook } from '@/components/living/LivingHandbook';
import { LivingDetail } from '@/components/living/LivingDetail';
import { BagControls } from '@/components/living/BagControls';
import { CreatureCard } from '@/components/handbook/CreatureCard';
import { useBag } from '@/services/bagService';
import { useCraftRun } from '@/services/craftQueueService';
import { useCraftQueueStore } from '@/stores/craftQueueStore';
import { useWishlistStore } from '@/stores/wishlistStore';
import { creatures } from '@/utils/handbookCreatures';

const byName = (catalog: LivingCatalog, name: string) => catalog.items.find((item) => item.name === name)!;
let dom: ReturnType<typeof makeWorkbenchDom>;
let root: Root;

beforeEach(async () => {
  dom = makeWorkbenchDom();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('document', dom.document);
  vi.stubGlobal('window', dom.document.defaultView);
  const { createRoot } = await import('react-dom/client');
  root = createRoot(dom.document.body.appendChild(dom.document.createElement('div')) as unknown as HTMLElement);
});
afterEach(async () => {
  lag.shown = undefined;
  await React.act(async () => root.unmount());
  vi.unstubAllGlobals();
});

const render = (node: React.ReactNode) => React.act(async () => root.render(node));
const elements = () => dom.document.body.elements() as WorkbenchElement[];
const buttons = () => elements().filter((element) => element.tagName.toLowerCase() === 'button');
const button = (text: string) => buttons().find((element) => element.textContent.includes(text))!;
const click = (element: WorkbenchElement) => React.act(async () => element.click());

describe('the detail of an item', () => {
  const detail = async (catalog: LivingCatalog, name: string, owned: string[] = []) => {
    const calls = { onToggle: vi.fn(), onOpen: vi.fn(), onSearchAggregator: vi.fn(), onJumpToNeighbor: vi.fn() };
    await render(React.createElement(LivingDetail, { catalog, item: byName(catalog, name), owned: new Set(owned), ...calls }));
    return calls;
  };

  it('lists the materials of a crafted piece and its set with the progress', async () => {
    const chair = byName(furnitureCatalog, '灿烂月亮椅');
    const calls = await detail(furnitureCatalog, '灿烂月亮椅', [String(chair.id)]);
    const text = dom.document.body.textContent;
    expect(text).toContain('handbook.living.craft陨星矿石 ×10');
    expect(text).toContain('完成相关备忘事项');
    expect(text).toContain(`handbook.collectedCount(count=1,total=${furnitureCatalog.sets.get('灿烂星')!.length})`);
    expect(button('aggregator.tabTitle')).toBeUndefined(); // no shop sells it
    await click(button('灿烂星双人椅'));
    expect(calls.onOpen).toHaveBeenCalledWith(String(byName(furnitureCatalog, '灿烂星双人椅').id));
    await click(button('handbook.labels.owned'));
    expect(calls.onToggle).toHaveBeenCalledWith(String(chair.id));
  });

  it('says what crafting it earns, or that this cannot be worked out', async () => {
    await detail(furnitureCatalog, '绿意铁桥');
    expect(dom.document.body.textContent).toContain('handbook.living.profitValue(profit=+120,sell=720,materials=600)');
    await detail(furnitureCatalog, '红橡木软垫单人椅');
    expect(dom.document.body.textContent).toContain('(profit=-70,sell=80,materials=150)');
    await detail(furnitureCatalog, '人和家顺红包塔');
    expect(dom.document.body.textContent).toContain('handbook.living.profitUnknown');
    await detail(furnitureCatalog, '布艺小方凳');
    expect(dom.document.body.textContent).not.toContain('handbook.living.profit');
  });

  it('searches the aggregator for what the shop sells, by its Chinese name', async () => {
    const calls = await detail(furnitureCatalog, '布艺小方凳');
    expect(dom.document.body.textContent).toContain('handbook.coinsAmount(price=220)');
    await click(button('aggregator.tabTitle'));
    expect(calls.onSearchAggregator).toHaveBeenCalledWith('布艺小方凳');
  });

  it('shows a price in its own currency and opens a neighbor', async () => {
    const calls = await detail(clothingCatalog, '露草农服');
    expect(dom.document.body.textContent).toContain('络米电视购1500 络米足迹');
    const neighbors = elements().filter((element) => element.tagName.toLowerCase() === 'dd').at(-1)!;
    await click(neighbors.elements('button')[0]);
    expect(calls.onJumpToNeighbor).toHaveBeenCalledTimes(1);
  });
});

it('marks nothing in bulk while the list has not caught up with the search box', async () => {
  // Review of #1479: the results lag behind the typing, and the button acts on the results.
  lag.shown = '';
  await render(React.createElement(LivingHandbook, { catalog: furnitureCatalog, title: '家具', browseLabel: '图鉴', pillLabel: '家具', open: true, variant: 'page' }));
  const batch = () => elements().find((element) => element.getAttribute('data-testid') === 'handbook-batch-mark-btn')!;
  const search = (text: string) => React.act(async () => elements().find((element) => element.localName === 'input')!.input(text));
  expect(batch().getAttribute('disabled')).toBeNull();
  await search('椅');
  expect(batch().getAttribute('disabled')).not.toBeNull();
  lag.shown = '椅子';
  await search('椅子');
  expect(batch().getAttribute('disabled')).toBeNull();
});

it('shows everything again when the account open now has no scanned backpack', async () => {
  const stool = String(byName(furnitureCatalog, '布艺小方凳').id);
  const cards = () => elements().filter((element) => element.getAttribute('data-living-card') !== null).length;
  const { useBag } = await import('@/services/bagService');
  await render(React.createElement(LivingHandbook, { catalog: furnitureCatalog, title: '家具', browseLabel: '图鉴', pillLabel: '家具', open: true, variant: 'page' }));
  const all = cards();
  await React.act(async () => useBag.setState({ shelves: { furniture: { at: 1, unknown: 0, counts: { [stool]: 2 } } } }));
  await React.act(async () => dropdowns.get('handbook.progress')!.onChange('bag'));
  expect(cards()).toBe(1);
  await React.act(async () => useBag.setState({ shelves: {} }));
  expect(cards()).toBe(all);
  expect(dropdowns.get('handbook.progress')!.value).toBe('all');
});

it('a card toggles by its icon and opens by its name', async () => {
  const item = byName(clothingCatalog, '露草农服');
  const calls = { onOpen: vi.fn(), onToggle: vi.fn() };
  await render(React.createElement(LivingCard, { catalog: clothingCatalog, item, checked: false, layout: 'grid', ...calls }));
  await click(elements().find((element) => element.getAttribute('data-collect-icon') === 'no')!);
  expect(calls.onToggle).toHaveBeenCalledWith(String(item.id));
  expect(calls.onOpen).not.toHaveBeenCalled();
  await click(button('露草农服'));
  expect(calls.onOpen).toHaveBeenCalledWith(String(item.id));
});

it('puts a piece one can craft into the crafting queue and takes it out again', async () => {
  const chair = byName(furnitureCatalog, '灿烂月亮椅');
  const id = String(chair.id);
  const card = (item: LivingItem) => render(React.createElement(LivingCard, { catalog: furnitureCatalog, item, checked: false, bag: undefined, layout: 'grid', onOpen: vi.fn(), onToggle: vi.fn() }));
  const toggle = () => elements().find((element) => element.getAttribute('data-craft-toggle') !== null);
  useCraftQueueStore.setState({ entries: [] });
  useWishlistStore.setState({ wishes: { [id]: { count: 3 } } });
  await card(chair);
  await click(toggle()!);
  expect(useCraftQueueStore.getState().entries).toEqual([{ id, count: 3 }]); // as many as the wishlist asks for
  expect(toggle()!.getAttribute('aria-pressed')).toBe('true');
  await React.act(async () => useCraftRun.setState({ busy: true }));
  expect(toggle()!.getAttribute('disabled')).not.toBeNull();
  await React.act(async () => useCraftRun.setState({ busy: false }));
  await click(toggle()!);
  expect(useCraftQueueStore.getState().entries).toEqual([]);
  await card(byName(furnitureCatalog, '布艺小方凳')); // only from a shop
  expect(toggle()).toBeUndefined();
  useWishlistStore.setState({ wishes: {} });
});

it('says on the card and in the detail how many are in the backpack', async () => {
  const item = byName(furnitureCatalog, '布艺小方凳');
  const id = String(item.id);
  const props = { catalog: furnitureCatalog, item, onOpen: vi.fn(), onToggle: vi.fn() };
  type Counts = Record<string, number | null>;
  const shown = async (counts?: Counts, carried?: Counts) => {
    const bag = counts && { at: 0, unknown: 0, counts, ...(carried && { carried: { at: 0, counts: carried } }) };
    await render(React.createElement(React.Fragment, null,
      React.createElement(LivingCard, { ...props, bag, checked: true, layout: 'grid' }),
      React.createElement(LivingDetail, { ...props, bag, owned: new Set<string>() })));
    return [
      elements().find((element) => element.getAttribute('data-bag-count') !== null)?.textContent,
      elements().find((element) => element.getAttribute('data-living-bag') !== null)?.textContent.split(' · ')[0],
    ];
  };
  expect(await shown({ [id]: 26 })).toEqual(['bag.count(count=26)', 'bag.count(count=26)']);
  expect(await shown({ [id]: null })).toEqual(['bag.inBag', 'bag.inBag']);
  expect(await shown({}, { [id]: 26 })).toEqual(['bag.countOld(count=26)', 'bag.countOld(count=26)']);
  expect(dom.document.body.textContent).toContain('bag.oldNote');
  expect(await shown({ [id]: 3 }, {})).toEqual(['bag.count(count=3)', 'bag.count(count=3)']);
  expect(dom.document.body.textContent).not.toContain('bag.oldNote');
  expect(await shown({})).toEqual([undefined, undefined]);
  expect(await shown()).toEqual([undefined, undefined]);
});

describe('the backpack on the creature page', () => {
  const shelf = (counts: Record<string, number | null>) => ({ at: 0, unknown: 0, counts });
  const pill = () => elements().find((element) => element.getAttribute('data-bag-count') !== null)?.textContent;
  afterEach(() => useBag.setState({ shelves: {}, sections: ['furniture'] }));

  it('shows how many there are, for a fish from the cooking inventory and for an insect from its tab', async () => {
    const card = (name: string, compact = false) => {
      const item = creatures.find(({ names }) => names['zh-CN'] === name)!;
      return render(React.createElement(CreatureCard, { item, checked: true, onOpen: vi.fn(), onToggle: vi.fn(), slot: 1, compact }));
    };
    useBag.setState({ shelves: { ingredients: shelf({ 41001: 115 }), creatures: shelf({ 44062: 3 }) } });
    await card('三色锦鲤');
    expect(pill()).toBe('bag.count(count=115)');
    await card('萤火虫', true);
    expect(pill()).toBe('bag.count(count=3)');
    await card('太阳鱼');
    expect(pill()).toBeUndefined();
  });

  it('offers all six tabs of the game, starting with the creatures', async () => {
    await render(React.createElement(BagControls, { section: 'creatures' }));
    await click(elements().find((element) => element.getAttribute('data-testid') === 'bag-scan-trigger')!);
    const chosen = buttons().filter((element) => element.getAttribute('aria-pressed') !== null);
    expect(chosen.map((element) => [element.textContent, element.getAttribute('aria-pressed')])).toEqual([
      ['bag.tabConsumables', 'false'], ['bag.tabPlanting', 'false'], ['bag.tabCreatures', 'true'],
      ['bag.tabClothing', 'false'], ['bag.tabFurniture', 'false'], ['bag.tabOthers', 'false'],
    ]);
  });
});
