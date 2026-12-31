import * as React from 'react';
import type { Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeWorkbenchDom, type WorkbenchElement } from './stubs/workbenchDom';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}(${Object.entries(params).map(([k, v]) => `${k}=${String(v)}`).join(',')})` : key,
    i18n: { language: 'zh-CN', resolvedLanguage: 'zh-CN' },
  }),
}));
vi.mock('@/records/inventory/backpackStore', async (original) => ({
  ...(await original<typeof import('@/records/inventory/backpackStore')>()),
  loadBackpack: async () => undefined,
}));
vi.mock('@/components/items/HandbookItemIcon', () => ({ HandbookItemIcon: () => null }));

import { GiftTagPeek } from '@/features/neighbors/GiftTagPeek';
import { useBackpack } from '@/records/inventory/backpackStore';
import { loadBackpackItemIds } from '@/catalog/backpackItemIds';
import type { Inventory } from '@/records/inventory/inventory';
import { clothingCatalog } from '@/catalog/clothingCatalog';
import { furnitureCatalog } from '@/catalog/furnitureCatalog';
import { giftTagCount, giftTagItems } from '@/catalog/handbookGiftTags';
import { loadBackpackItemIds as loadIds } from '@/catalog/backpackItemIds';
import { giftItem } from '@/catalog/handbookGiftItems';
import { neighbors } from '@/catalog/handbookNeighbors';
import { loadLivingEntries, type LivingEntries } from '@/catalog/livingLookup';
import { neighborVersionId } from '@/catalog/neighborVersion';
import { readRecord } from './stubs/accountRecord';
import { afterScans, partlyKnown } from './stubs/inventory';

let dom: ReturnType<typeof makeWorkbenchDom>;
let root: Root;

let living: LivingEntries;
beforeAll(async () => { living = await loadLivingEntries(); });
beforeEach(async () => {
  dom = makeWorkbenchDom();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('document', dom.document);
  vi.stubGlobal('window', dom.document.defaultView);
  const { createRoot } = await import('react-dom/client');
  root = createRoot(dom.document.body.appendChild(dom.document.createElement('div')) as unknown as HTMLElement);
});
afterEach(async () => {
  await React.act(async () => root.unmount());
  useBackpack.setState({ record: null });
  vi.unstubAllGlobals();
});

const elements = () => dom.document.body.elements() as WorkbenchElement[];
const attribute = (name: string) => elements().find((element) => element.getAttribute(name) !== null);
const rows = () => elements().filter((element) => element.tagName.toLowerCase() === 'li').map((element) => element.textContent);
const peek = (name: string) => React.createElement(GiftTagPeek, {
  tag: { name }, neighborId: 'manna', label: (text: string) => text, living, opener: () => undefined, onClose: vi.fn(),
});
const open = async (name: string, inventory: Inventory | null) => {
  useBackpack.setState({ record: inventory && readRecord({ inventory }) });
  await React.act(async () => {
    root.render(peek(name));
    await loadBackpackItemIds();
  });
};

describe('the item list of a gift tag', () => {
  it('has an id for every item it can list, so that none stays without a count', async () => {
    const ids = await loadBackpackItemIds();
    const names = new Set(neighbors.flatMap((neighbor) => Object.values(neighbor.gifts).flat())
      .filter((gift) => gift.kind === 'tag')
      .flatMap((gift) => {
        const list = giftTagItems(gift.name, living, 'manna');
        return list ? [...list.items, ...list.inferred, ...list.refused, ...list.unsure] : [];
      }));
    expect(names.size).toBeGreaterThan(1500);
    expect([...names].filter((name) => !ids.has(name))).toEqual([]);
  });

  it('leaves a page alone that was closed before the item names arrived', async () => {
    React.act(() => root.render(peek('白色')));
    React.act(() => root.unmount());
    const update = vi.fn(); // React asks the window what an update came from
    vi.stubGlobal('window', new Proxy(dom.document.defaultView as object, {
      get: (view, key) => (key === 'event' ? update() : Reflect.get(view, key)),
    }));
    await loadBackpackItemIds();
    expect(update).not.toHaveBeenCalled();
  });

  it('puts what is in the backpack first, whichever tab it is in', async () => {
    const ids = await loadBackpackItemIds();
    const [white, bench, top, shirt] = ['白百合', '布艺小方凳', '粉白波点吊带', '学院白衬衣'].map((name) => ids.get(name)!);
    const before = giftTagItems('白色', living, 'manna')!;
    // An outfit of the player's own is no gift; the version for neighbors is.
    expect(before.items).toContain('粉白波点吊带');
    await open('白色', afterScans({ furniture: { [bench]: 26 }, clothing: { [top]: 1, [neighborVersionId(shirt)]: 2 } }, { [white]: [51] }));
    expect(rows().slice(0, 2)).toEqual(['布艺小方凳×26', '学院白衬衣×2']);
    expect(rows()[before.items.length]).toBe('白百合×51'); // the first of the flowers guessed by colour
    expect(rows()).toHaveLength(giftTagCount(before));
    expect(rows().filter((row) => row.includes('×'))).toHaveLength(3);
  });

  it('puts the furniture that cannot be given last, and says so, with what is in the backpack', async () => {
    const ids = await loadBackpackItemIds();
    const list = giftTagItems('木制', living, 'manna')!;
    const [bench, own] = ['银杏叶长椅', list.unsure[0]];
    await open('木制', afterScans({ furniture: { [ids.get(bench)!]: 3, [ids.get(own)!]: 1 } }));
    const headings = elements().filter((element) => element.getAttribute('data-gift-tag-giving') !== null).map((element) => element.textContent);
    expect(headings).toEqual([`handbook.giving.unsure · handbook.itemCount(count=${list.unsure.length})`, `handbook.giving.refused · handbook.itemCount(count=${list.refused.length})`]);
    const [first, second] = [list.items.length + list.inferred.length, list.items.length + list.inferred.length + list.unsure.length];
    expect([rows()[first], rows()[second]]).toEqual([`${own}×1`, `${bench}×3`]);
    expect(rows()).toHaveLength(giftTagCount(list));
    // Nothing of the kind among creatures.
    await open('水生生物', partlyKnown());
    expect(attribute('data-gift-tag-giving')).toBeUndefined();
  });

  it('says when a number was not read or is an earlier one', async () => {
    const ids = await loadBackpackItemIds();
    const [first, second] = giftTagItems('水生生物')!.items;
    await open('水生生物', partlyKnown({ [ids.get(first)!]: [{ unread: true }], [ids.get(second)!]: [{ old: 4 }] }));
    expect(rows().slice(0, 2)).toEqual([`${first}×?`, `${second}×4`]);
    const tips = elements().filter((element) => element.getAttribute('data-bag-count') !== null)
      .map((element) => element.getAttribute('aria-label'));
    expect(tips).toEqual(['bag.inBag', 'bag.countOld(count=4)']);
  });

  it('lists them without any count before the first scan', async () => {
    await open('水生生物', partlyKnown());
    expect(rows()).toEqual([...giftTagItems('水生生物')!.items]);
  });
});

it('counts the bamboo that is cut, which neighbors take, not the plant of the same name', async () => {
  expect((await loadIds()).get('竹子')).toBe(giftItem('竹子')!.id);
});

it('takes nothing else for something of the same name: only the bamboo shares one', async () => {
  // When another one is listed, `catalog/backpackItemIds.ts` has to say which of the two is meant where only the name stands.
  const { default: goods } = await import('@resource-data/bag_items.json');
  const names = [...(goods as unknown as readonly [number, string][]).map(([, name]) => name),
    ...[...furnitureCatalog.items, ...clothingCatalog.items].map(({ name }) => name)];
  expect(names.filter((name, index) => names.indexOf(name) !== index)).toEqual(['竹子']);
  // Nor is the short name that the handbook has for some flowers the name of another thing.
  const short = names.filter((name) => name.includes('大花马齿苋')).map((name) => name.replace('大花马齿苋', '马齿苋'));
  expect(short.length).toBeGreaterThan(0);
  expect(short.filter((name) => names.includes(name))).toEqual([]);
});
