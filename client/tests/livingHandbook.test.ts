import * as React from 'react';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clothingCatalog } from '@/catalog/clothingCatalog';
import { furnitureCatalog } from '@/catalog/furnitureCatalog';
import type { LivingCatalog, LivingItem } from '@/catalog/livingCatalog';
import { readRecord } from './stubs/accountRecord';
import { inventoryOf, partlyKnown, scanOf } from './stubs/inventory';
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
vi.mock('@/utils/hostClient', async () => (await import('./stubs/accountRecord')).withRecords({ read: () => { throw new Error('this test has no host'); } }));
vi.mock('@/components/items/HandbookItemIcon', () => ({ HandbookItemIcon: () => null }));

import { FurnitureWorkbenchModal } from '@/features/furniture-clothing/FurnitureWorkbenchModal';
import { LivingCard } from '@/features/furniture-clothing/LivingCard';
import { LivingHandbook } from '@/features/furniture-clothing/LivingHandbook';
import { LivingDetail } from '@/features/furniture-clothing/LivingDetail';
import { qualityClass } from '@/components/items/qualityClass';
import { BackpackControls } from '@/components/items/BackpackControls';
import { CreatureCard } from '@/features/creatures/CreatureCard';
import { useBackpack } from '@/records/inventory/backpackStore';
import { useBackpackScan } from '@/flows/backpackScan';
import { useCraftRun } from '@/flows/craftQueue';
import { useCraftQueueStore } from '@/records/craftQueue/craftQueueStore';
import { useMarksStore } from '@/records/marks/handbookMarksStore';
import { useWishlistStore } from '@/records/wishlist/wishlistStore';
import { creatures } from '@/catalog/handbookCreatures';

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
/** These pieces of furniture are marked, and the pages know it */
const collected = (...ids: string[]) => {
  const record = readRecord({ marks: { furniture: Object.fromEntries(ids.map((id) => [id, '2026-12-01T00:00:00Z'])) }, whole: { furniture: true } });
  useMarksStore.setState({ record, told: record });
};

describe('the detail of an item', () => {
  const detail = async (catalog: LivingCatalog, name: string, owned: string[] = []) => {
    const calls = { onToggle: vi.fn(), onOpen: vi.fn(), onSearchAggregator: vi.fn(), onJumpToNeighbor: vi.fn() };
    await render(React.createElement(LivingDetail, { catalog, item: byName(catalog, name), named: false, owned: new Set(owned), ...calls }));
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

  it('says that a piece cannot be given instead of which neighbors like it', async () => {
    const neighborsOf = async (name: string) => {
      await detail(furnitureCatalog, name);
      return [dom.document.body.textContent.includes('handbook.living.neighbors'), elements().find((element) => element.getAttribute('data-living-giving') !== null)?.textContent, button('鹤玉') !== undefined];
    };
    expect(await neighborsOf('花野栖居浴缸')).toEqual([true, 'handbook.giving.refused', false]);
    expect(await neighborsOf('蓝色拼花瓷浴缸')).toEqual([true, undefined, true]);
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
    expect(calls.onSearchAggregator).toHaveBeenCalledWith('布艺小方凳', 'shop');
  });

  it('lists the gift boxes a set comes from, and searches each box in the aggregator', async () => {
    const calls = await detail(furnitureCatalog, '凉草双人沙发');
    const text = dom.document.body.textContent;
    expect(text).toContain('塔法创想礼盒·一');
    expect(text).toContain('塔法创想礼盒·三');
    expect(text).toContain('handbook.living.giftBoxNote');
    const box = elements().find((element) => element.getAttribute('data-shop-search') === '塔法创想礼盒·二')!;
    await click(box);
    expect(calls.onSearchAggregator).toHaveBeenCalledWith('塔法创想礼盒·二', 'shop');
  });

  it('gives the 裁荷 set the Hexia gift boxes, and other items no gift box note', async () => {
    await detail(furnitureCatalog, '裁荷长沙发');
    expect(dom.document.body.textContent).toContain('禾夏创想礼盒·一');
    expect(dom.document.body.textContent).not.toContain('塔法创想礼盒');
    await detail(furnitureCatalog, '灿烂月亮椅');
    expect(dom.document.body.textContent).not.toContain('handbook.living.giftBoxNote');
  });

  it('shows a price in its own currency, and no reactions of neighbors to what they cannot wear', async () => {
    await detail(clothingCatalog, '露草农服');
    expect(dom.document.body.textContent).toContain('络米电视购1500 络米足迹');
    expect(dom.document.body.textContent).not.toContain('handbook.living.neighbors');
  });

  it('says where the version for neighbors is sold and opens a neighbor who likes it', async () => {
    const calls = await detail(clothingCatalog, '眠月睡袍');
    expect(dom.document.body.textContent).toContain(`handbook.living.wardrobe · handbook.living.neighborCoins(price=${byName(clothingCatalog, '眠月睡袍').neighborPrice})`);
    expect(dom.document.body.textContent).not.toContain('handbook.living.neighborSizes'); // all three
    expect(dom.document.body.textContent).toMatch(/handbook\.living\.neighbor(Market|First)/);
    const neighbors = elements().filter((element) => element.tagName.toLowerCase() === 'dd').at(-1)!;
    await click(neighbors.elements('button')[0]);
    expect(calls.onJumpToNeighbor).toHaveBeenCalledTimes(1);
  });
});

it('says when an outfit comes in no large size, and names no neighbor who cannot wear it', async () => {
  await render(React.createElement(LivingDetail, { catalog: clothingCatalog, item: byName(clothingCatalog, '星礼巡乐裤'), named: false,
    owned: new Set<string>(), onToggle: vi.fn(), onOpen: vi.fn(), onJumpToNeighbor: vi.fn() }));
  const text = dom.document.body.textContent;
  expect(text).toContain('handbook.living.neighborSizes(sizes=M/S)');
  expect(text).toContain('云果'); // both like red
  expect(text).not.toContain('多杰朗');
});

it('shows a second source selector only for a group with choices and clears it on a switch', async () => {
  dropdowns.clear();
  await render(React.createElement(LivingHandbook, {
    catalog: clothingCatalog, title: '服饰', browseLabel: '图鉴', pillLabel: '服饰', open: true, variant: 'page',
  }));
  const source = () => dropdowns.get('handbook.living.way')!;
  const detail = () => dropdowns.get('handbook.living.wayDetail');
  expect(detail()).toBeUndefined();
  await React.act(async () => source().onChange('络米电视购'));
  expect(detail()?.value).toBe('any');
  await React.act(async () => detail()!.onChange('络米电视购盲盒'));
  const cards = () => elements().filter(el => el.getAttribute('data-living-card') !== null);
  expect(cards()).toHaveLength(clothingCatalog.items.filter(item => item.sources?.includes('络米电视购盲盒')).length);
  await React.act(async () => source().onChange('星空街市'));
  expect(detail()?.value).toBe('any');
  expect(cards().length).toBeGreaterThan(0);
  dropdowns.delete('handbook.living.wayDetail');
  await React.act(async () => source().onChange('季卡'));
  expect(detail()).toBeUndefined();
  await click(button('handbook.resetFilters'));
  expect(source().value).toBe('any');
});

it('shows the version for neighbors while choosing a gift, and says what the shops sell', async () => {
  await render(React.createElement(LivingHandbook, {
    catalog: clothingCatalog, title: '服饰', browseLabel: '图鉴', pillLabel: '服饰', open: true, variant: 'page', onSearchAggregator: vi.fn(),
  }));
  const cards = () => elements().filter((element) => element.getAttribute('data-living-card') !== null);
  const shops = () => elements().filter((element) => element.getAttribute('data-shop-search') !== null);
  const note = () => elements().find((element) => element.getAttribute('data-neighbor-note') !== null)?.textContent;
  expect(shops().length).toBeGreaterThan(0);
  expect(note()).toBeUndefined();
  await click(elements().find((element) => element.getAttribute('data-neighbor-version-filter') !== null)!);
  expect(cards().length).toBeGreaterThan(0);
  expect(cards().every((card) => /neighborCoins|unknown/.test(card.textContent))).toBe(true);
  expect(shops().length).toBeGreaterThan(0);
  expect(note()).toBe('handbook.living.neighborMarket');
  await click(button('handbook.resetFilters'));
  expect(note()).toBeUndefined();
  await click(elements().find((element) => element.getAttribute('data-living-filters-toggle') !== null)!);
  await click(elements().find((element) => element.getAttribute('data-neighbor-option') === 'manna')!);
  expect(cards().every((card) => /neighborCoins|unknown/.test(card.textContent))).toBe(true);
});

it('calls nothing collected or missing as long as nobody knows, and has no number of it', async () => {
  const chair = String(byName(furnitureCatalog, '灿烂月亮椅').id);
  const all = furnitureCatalog.items.length;
  const at = (name: string) => elements().find((element) => element.getAttribute(name) !== null);
  const shown = () => ({
    pill: elements().find((element) => element.getAttribute('aria-label')?.startsWith('家具 '))!.getAttribute('aria-label'),
    icons: [...new Set(elements().map((element) => element.getAttribute('data-collect-icon')).filter((state) => state !== null))].sort(),
    hint: at('data-collect-icon-hint') !== undefined,
    batch: elements().find((element) => element.getAttribute('data-testid') === 'handbook-batch-mark-btn')!.getAttribute('disabled') === null,
    cards: elements().filter((element) => element.getAttribute('data-living-card') !== null).length,
  });
  useMarksStore.setState(useMarksStore.getInitialState(), true);
  // This host answers nothing
  await render(React.createElement(LivingHandbook, { catalog: furnitureCatalog, title: '家具', browseLabel: '图鉴', pillLabel: '家具', open: true, variant: 'page' }));
  const unknown = { pill: `家具 ?/${all}`, icons: ['unknown'], hint: false, batch: false, cards: 48 };
  expect(shown()).toEqual(unknown);
  expect(at('data-page-notice')!.textContent).toMatch(/^Collection marks.*: cannot be read/);
  // A filter that was set before leaves nothing out
  await React.act(async () => dropdowns.get('handbook.progress')!.onChange('missing'));
  expect([shown(), at('data-living-found')]).toEqual([unknown, undefined]);
  await React.act(async () => collected(chair));
  expect(shown()).toEqual({ pill: `家具 1/${all}`, icons: ['no'], hint: true, batch: true, cards: 48 });
  expect(at('data-living-found')!.textContent).toContain(`missing=${all - 1}`);
});

it('marks nothing in bulk while the list has not caught up with the search box', async () => {
  // Review of #1479: the results lag behind the typing, and the button acts on the results.
  lag.shown = '';
  collected();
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
  const { useBackpack } = await import('@/records/inventory/backpackStore');
  await render(React.createElement(LivingHandbook, { catalog: furnitureCatalog, title: '家具', browseLabel: '图鉴', pillLabel: '家具', open: true, variant: 'page' }));
  const all = cards();
  // The last chair was given away.
  const chair = String(byName(furnitureCatalog, '灿烂月亮椅').id);
  const inventory = inventoryOf({ [stool]: [2], [chair]: [{ count: 0, sure: true, typed: true }] }, { looks: { furniture: scanOf() } });
  await React.act(async () => useBackpack.setState({ record: readRecord({ inventory }) }));
  await React.act(async () => dropdowns.get('handbook.progress')!.onChange('bag'));
  expect(cards()).toBe(1);
  await React.act(async () => useBackpack.setState({ record: readRecord({ inventory: partlyKnown() }) }));
  expect(cards()).toBe(all);
  expect(dropdowns.get('handbook.progress')!.value).toBe('all');
});

it('keeps the search, the filters and the view while another tab is open', async () => {
  await render(React.createElement(LivingHandbook, { catalog: furnitureCatalog, title: '家具', browseLabel: '图鉴', pillLabel: '家具', open: true, variant: 'page' }));
  const at = (name: string) => elements().find((element) => element.getAttribute(name) !== null);
  const cards = () => elements().filter((element) => element.getAttribute('data-living-card') !== null).length;
  const tab = (name: string) => click(elements().find((element) => element.getAttribute('role') === 'tab' && element.textContent.includes(name))!);
  const all = furnitureCatalog.items.length;
  expect(at('data-living-found')).toBeUndefined(); // nothing is filtered
  expect(elements().find((element) => element.getAttribute('data-testid') === 'handbook-batch-mark-btn')!.textContent).toContain(`count=${all}`);

  await React.act(async () => elements().find((element) => element.localName === 'input')!.input('花野栖居'));
  await click(at('data-living-filters-toggle')!);
  await React.act(async () => dropdowns.get('handbook.living.quality')!.onChange('5'));
  await click(elements().find((element) => element.getAttribute('aria-label') === 'handbook.list')!);
  const shown = () => [cards(), at('data-living-found')?.textContent, at('data-living-filters-toggle')?.textContent, at('data-living-list-head') !== undefined];
  const before = shown();
  expect(before).toEqual([3, expect.stringContaining('total=3'), 'handbook.filters1', true]);
  await tab('handbook.living.wishTab');
  expect(cards()).toBe(0);
  await tab('图鉴');
  expect(shown()).toEqual(before);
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

it('leaves to the detail what the picture tells, and names only the places it does not', async () => {
  const card = async (catalog: LivingCatalog, name: string, layout: 'grid' | 'list' = 'grid') => {
    await render(React.createElement(LivingCard, { catalog, item: byName(catalog, name), checked: true, inventory: null, layout, onOpen: vi.fn(), onToggle: vi.fn() }));
    return dom.document.body.textContent;
  };
  for (const layout of ['grid', 'list'] as const) {
    expect(await card(furnitureCatalog, '布艺小方凳', layout)).not.toMatch(/qualities|单人椅/);
    expect(await card(clothingCatalog, '露草农服', layout)).not.toMatch(/qualities|上装/);
    expect(await card(furnitureCatalog, '点星挂饰', layout)).toContain('顶挂装饰');
    expect(await card(clothingCatalog, '岁岁亨通披风', layout)).toContain('背部饰品');
  }
  const icon = elements().find((element) => element.getAttribute('data-collect-icon') !== null)!;
  expect(icon.getAttribute('data-mp-tooltip')).toContain('handbook.living.qualities.');
  const item = byName(furnitureCatalog, '布艺小方凳');
  const detail = (named: boolean) => render(React.createElement(LivingDetail, { catalog: furnitureCatalog, item, named, inventory: null, owned: new Set<string>(), onOpen: vi.fn(), onToggle: vi.fn() }));
  const titles = () => elements().filter((element) => element.localName === 'h3' && element.textContent === item.name);
  await detail(true); // the window has the name already
  expect(titles()).toEqual([]);
  expect(dom.document.body.textContent).toContain('座椅 · 单人椅');
  await detail(false);
  expect(titles()).toHaveLength(1);
});

it('tells the two highest qualities apart by their background', () => {
  expect(new Set([1, 2, 3, 4, 5].map(qualityClass)).size).toBe(5);
});

it('puts a piece one can craft into the crafting queue and takes it out again', async () => {
  const chair = byName(furnitureCatalog, '灿烂月亮椅');
  const id = String(chair.id);
  const card = (item: LivingItem) => render(React.createElement(LivingCard, { catalog: furnitureCatalog, item, checked: false, inventory: null, layout: 'grid', onOpen: vi.fn(), onToggle: vi.fn() }));
  const toggle = () => elements().find((element) => element.getAttribute('data-craft-toggle') !== null);
  useCraftQueueStore.setState({ entries: [] });
  useWishlistStore.setState({ record: readRecord({ wishes: { [id]: { count: 3 } } }) });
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
  useWishlistStore.setState({ record: null });
});

it('says on the card and in the detail how many are in the backpack', async () => {
  const item = byName(furnitureCatalog, '布艺小方凳');
  const id = String(item.id);
  const props = { catalog: furnitureCatalog, item, onOpen: vi.fn(), onToggle: vi.fn() };
  const shown = async (...level: Parameters<typeof inventoryOf>[0][string]) => {
    const inventory = inventoryOf(level.length ? { [id]: level } : {});
    await render(React.createElement(React.Fragment, null,
      React.createElement(LivingCard, { ...props, inventory, checked: true, layout: 'grid' }),
      React.createElement(LivingDetail, { ...props, inventory, named: false, owned: new Set<string>() })));
    const badges = elements().filter((element) => element.getAttribute('data-bag-count') !== null);
    expect(new Set(badges.map((badge) => badge.textContent)).size).toBeLessThan(2); // the same on both
    return [
      badges[0]?.textContent,
      badges[0]?.getAttribute('data-mp-tooltip')?.split(' · ')[0],
      elements().find((element) => element.getAttribute('data-living-bag') !== null)?.textContent.split(' · ')[0],
    ];
  };
  expect(await shown(26)).toEqual(['×26', 'bag.count(count=26)', 'bag.countLine']);
  expect(await shown({ unread: true })).toEqual(['×?', 'bag.inBag', 'bag.unreadLine']);
  expect(await shown({ old: 26 })).toEqual(['×26', 'bag.countOld(count=26)', 'bag.countLine']);
  expect(dom.document.body.textContent).toContain('bag.oldNote');
  expect(await shown(3)).toEqual(['×3', 'bag.count(count=3)', 'bag.countLine']);
  expect(dom.document.body.textContent).not.toContain('bag.oldNote');
  expect(await shown()).toEqual([undefined, undefined, undefined]);
});

describe('the backpack on the creature page', () => {
  const pill = () => elements().find((element) => element.getAttribute('data-bag-count') !== null)?.textContent;
  afterEach(() => { useBackpack.setState({ record: null }); useBackpackScan.setState({ sections: ['furniture'] }); });

  it('shows how many there are, for a fish from the cooking inventory and for an insect from its tab', async () => {
    const card = (name: string, compact = false) => {
      const item = creatures.find(({ names }) => names['zh-CN'] === name)!;
      return render(React.createElement(CreatureCard, { item, checked: true, onOpen: vi.fn(), onToggle: vi.fn(), slot: 1, compact }));
    };
    useBackpack.setState({ record: readRecord({ inventory: partlyKnown({ 41001: [111, 0, 4], 44062: [3] }) }) });
    await card('三色锦鲤');
    expect(pill()).toBe('×115');
    await card('萤火虫', true);
    expect(pill()).toBe('×3');
    await card('太阳鱼');
    expect(pill()).toBeUndefined();
  });

  it('offers the tabs with the materials on both furniture tabs that ask for them', async () => {
    const trigger = () => elements().find((element) => element.getAttribute('data-testid') === 'bag-scan-trigger')!;
    await render(React.createElement(FurnitureWorkbenchModal, { open: true, onClose: vi.fn(), variant: 'page' }));
    const preset = async (tab: string) => {
      await click(buttons().find((element) => element.getAttribute('role') === 'tab' && element.textContent.startsWith(tab))!);
      await click(trigger());
      return useBackpackScan.getState().sections;
    };
    expect(await preset('handbook.living.furnitureTab')).toEqual(['furniture']);
    expect(await preset('materialStock.tab')).toEqual(['planting', 'creatures']);
    expect(await preset('craftQueue.tab')).toEqual(['planting', 'creatures']);
  });

  it('offers all six tabs of the game, starting with the creatures', async () => {
    await render(React.createElement(BackpackControls, { section: 'creatures' }));
    await click(elements().find((element) => element.getAttribute('data-testid') === 'bag-scan-trigger')!);
    const chosen = buttons().filter((element) => element.getAttribute('aria-pressed') !== null);
    expect(chosen.map((element) => [element.textContent, element.getAttribute('aria-pressed')])).toEqual([
      ['bag.tabConsumables', 'false'], ['bag.tabPlanting', 'false'], ['bag.tabCreatures', 'true'],
      ['bag.tabClothing', 'false'], ['bag.tabFurniture', 'false'], ['bag.tabOthers', 'false'],
    ]);
  });

  it('explains and sums up only the chosen tabs, and shows the log once there is one', async () => {
    useBackpack.setState({ record: readRecord({ inventory: partlyKnown({}, { looks: {
      ingredients: scanOf({ found: 1 }), creatures: scanOf({ found: 1 }), furniture: scanOf({ unknown: 1, found: 2, unread: 1, old: 1 }),
    } }) }) });
    await render(React.createElement(BackpackControls, { section: 'furniture' }));
    await click(elements().find((element) => element.getAttribute('data-testid') === 'bag-scan-trigger')!);
    const found = () => elements().filter((element) => element.getAttribute('data-bag-summary') !== null);
    const notes = () => elements().filter((element) => element.localName === 'li').map((element) => element.textContent);
    const log = () => elements().find((element) => element.getAttribute('data-scan-log') !== null);
    expect(notes()).toEqual(['bag.iconNote', 'bag.collectNote']);
    expect(found().map((element) => element.getAttribute('data-bag-summary'))).toEqual(['furniture']);
    for (const part of ['count=2', 'bag.unknown(count=1)', 'bag.unread(count=1)', 'bag.carried(count=1)']) expect(found()[0].textContent).toContain(part);
    expect(log()).toBeUndefined();

    // Creatures hold ingredients, consumables neither those nor anything a handbook collects.
    await click(buttons().find((element) => element.textContent === 'bag.tabCreatures')!);
    await click(buttons().find((element) => element.textContent === 'bag.tabFurniture')!);
    expect(notes()).toEqual(['bag.iconNote', 'bag.collectNote', 'bag.ingredientNote']);
    expect(found().map((element) => element.getAttribute('data-bag-summary'))).toEqual(['ingredients', 'creatures']);
    await click(buttons().find((element) => element.textContent === 'bag.tabConsumables')!);
    await click(buttons().find((element) => element.textContent === 'bag.tabCreatures')!);
    expect(notes()).toEqual(['bag.iconNote']);
    expect(found()).toEqual([]);
    await React.act(async () => useBackpackScan.setState({ lines: ['one', 'two'] }));
    expect(log()!.textContent).toBe('two\none');
    useBackpackScan.setState({ lines: [] });
  });
});
