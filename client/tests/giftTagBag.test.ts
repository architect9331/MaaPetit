import * as React from 'react';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeWorkbenchDom, type WorkbenchElement } from './stubs/workbenchDom';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}(${Object.entries(params).map(([k, v]) => `${k}=${String(v)}`).join(',')})` : key,
    i18n: { language: 'zh-CN', resolvedLanguage: 'zh-CN' },
  }),
}));
vi.mock('@/services/bagService', async (original) => ({
  ...(await original<typeof import('@/services/bagService')>()),
  loadBagShelves: async () => undefined,
}));
vi.mock('@/components/handbook/HandbookItemIcon', () => ({ HandbookItemIcon: () => null }));

import { GiftTagPeek } from '@/components/handbook/GiftTagPeek';
import { useBag } from '@/services/bagService';
import { loadBagItemIds } from '@/utils/bagItemIds';
import type { BagShelves } from '@/utils/bagLiving';
import { clothingCatalog } from '@/utils/clothingCatalog';
import { furnitureCatalog } from '@/utils/furnitureCatalog';
import { giftTagItems } from '@/utils/handbookGiftTags';
import { neighbors } from '@/utils/handbookNeighbors';
import { loadLivingEntries, type LivingEntries } from '@/utils/livingLookup';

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
  await React.act(async () => root.unmount());
  useBag.setState({ shelves: {} });
  vi.unstubAllGlobals();
});

const elements = () => dom.document.body.elements() as WorkbenchElement[];
const attribute = (name: string) => elements().find((element) => element.getAttribute(name) !== null);
const rows = () => elements().filter((element) => element.tagName.toLowerCase() === 'li').map((element) => element.textContent);
const peek = (name: string, living: LivingEntries = new Map()) => React.createElement(GiftTagPeek, {
  tag: { name }, label: (text: string) => text, living, onOpenLiving: vi.fn(), onClose: vi.fn(),
});
const open = async (name: string, shelves: BagShelves, living?: LivingEntries) => {
  useBag.setState({ shelves });
  await React.act(async () => {
    root.render(peek(name, living));
    await loadBagItemIds();
  });
};
const shelf = (counts: Record<string, number | null>, old: Record<string, number> = {}) =>
  ({ at: 0, unknown: 0, counts, carried: { at: 0, counts: old } });

describe('the item list of a gift tag', () => {
  it('has an id for every item it can list, so that none stays without a count', async () => {
    const ids = await loadBagItemIds();
    const names = new Set(neighbors.flatMap((neighbor) => Object.values(neighbor.gifts).flat())
      .filter((gift) => gift.kind === 'tag')
      .flatMap((gift) => {
        const list = giftTagItems(gift.name);
        return list ? [...list.items, ...list.inferred] : [];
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
    await loadBagItemIds();
    expect(update).not.toHaveBeenCalled();
  });

  it('puts what is in the backpack first, whichever tab it is in', async () => {
    const ids = await loadBagItemIds();
    const [white, bench] = ['白百合', '布艺小方凳'].map((name) => ids.get(name)!);
    const before = giftTagItems('白色')!;
    await open('白色', { furniture: shelf({ [bench]: 26 }), ingredients: shelf({ [white]: 51 }) });
    expect(attribute('data-gift-tag-bag')?.textContent).toBe('handbook.giftTagInBag(count=2)');
    expect(rows()[0]).toBe('布艺小方凳×26');
    expect(rows()[before.items.length]).toBe('白百合×51'); // the first of the flowers guessed by colour
    expect(rows()).toHaveLength(before.items.length + before.inferred.length);
    expect(rows().filter((row) => row.includes('×'))).toHaveLength(2);
  });

  it('says when a number was not read or is an earlier one', async () => {
    const ids = await loadBagItemIds();
    const [first, second] = giftTagItems('鱼')!.items;
    await open('鱼', { creatures: shelf({ [ids.get(first)!]: null }, { [ids.get(second)!]: 4 }) });
    expect(rows().slice(0, 2)).toEqual([`${first}×?`, `${second}×4`]);
    const tips = elements().filter((element) => element.getAttribute('data-bag-count') !== null)
      .map((element) => element.getAttribute('aria-label'));
    expect(tips).toEqual(['bag.inBag', 'bag.countOld(count=4)']);
  });

  it.each([{ known: 'nothing', shelves: {} }, { known: 'the ingredients read at the stove', shelves: { ingredients: shelf({ 30161: 3 }) } }])(
    'tells how to get the counts as long as $known is all that was read', async ({ shelves }) => {
      await open('鱼', shelves);
      expect(attribute('data-gift-tag-bag')?.textContent).toBe('handbook.giftTagNoBag(count=0)');
      expect(rows()).toEqual([...giftTagItems('鱼')!.items]);
    });

  it('does not say that there is none of it after a scan: what was not seen may be there', async () => {
    await open('鱼', { furniture: shelf({ 1101: 2 }) });
    expect(attribute('data-gift-tag-bag')).toBeUndefined();
  });

  it('does not count the clothes the player wears, which cannot be given', async () => {
    const [ids, living] = await Promise.all([loadBagItemIds(), loadLivingEntries()]);
    const worn = giftTagItems('白色')!.items.find((name) => living.get(name)?.catalog.id === 'clothing')!;
    await open('白色', { clothing: shelf({ [ids.get(worn)!]: 1 }) }, living);
    expect(rows().filter((row) => row.includes('×'))).toEqual([]);
  });
});

it('takes nothing else for something of the same name: only the bamboo shares one', async () => {
  // When another one is listed, `bagItemIds.ts` has to say which of the two is meant where only the name stands.
  const { default: goods } = await import('@resource-data/bag_items.json');
  const names = [...(goods as unknown as readonly [number, string][]).map(([, name]) => name),
    ...[...furnitureCatalog.items, ...clothingCatalog.items].map(({ name }) => name)];
  expect(names.filter((name, index) => names.indexOf(name) !== index)).toEqual(['竹子']);
  // Nor is the short name that the handbook has for some flowers the name of another thing.
  const short = names.filter((name) => name.includes('大花马齿苋')).map((name) => name.replace('大花马齿苋', '马齿苋'));
  expect(short.length).toBeGreaterThan(0);
  expect(short.filter((name) => names.includes(name))).toEqual([]);
});
