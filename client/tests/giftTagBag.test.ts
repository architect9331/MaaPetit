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
vi.mock('@/services/bagService', async (original) => ({
  ...(await original<typeof import('@/services/bagService')>()),
  loadBagShelves: async () => undefined,
}));
vi.mock('@/components/handbook/HandbookItemIcon', () => ({ HandbookItemIcon: () => null }));

import { GiftTagPeek } from '@/components/handbook/GiftTagPeek';
import { useBag } from '@/services/bagService';
import { loadBagItemIds } from '@/utils/bagItemIds';
import type { BagShelves } from '@/utils/bagLiving';
import { giftTagItems } from '@/utils/handbookGiftTags';
import { loadBagItemIds as loadIds } from '@/utils/bagItemIds';
import { giftItem } from '@/utils/handbookGiftItems';
import { neighbors } from '@/utils/handbookNeighbors';
import { loadLivingEntries, type LivingEntries } from '@/utils/livingLookup';
import { neighborVersionId } from '@/utils/neighborVersion';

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
  useBag.setState({ shelves: {} });
  vi.unstubAllGlobals();
});

const elements = () => dom.document.body.elements() as WorkbenchElement[];
const attribute = (name: string) => elements().find((element) => element.getAttribute(name) !== null);
const rows = () => elements().filter((element) => element.tagName.toLowerCase() === 'li').map((element) => element.textContent);
const open = async (name: string, shelves: BagShelves) => {
  useBag.setState({ shelves });
  await React.act(async () => {
    root.render(React.createElement(GiftTagPeek, { tag: { name }, neighborId: 'manna', label: (text: string) => text, living, opener: () => undefined, onClose: vi.fn() }));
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
        const list = giftTagItems(gift.name, living, 'manna');
        return list ? [...list.items, ...list.inferred] : [];
      }));
    expect(names.size).toBeGreaterThan(1500);
    expect([...names].filter((name) => !ids.has(name))).toEqual([]);
  });

  it('puts what is in the backpack first, whichever tab it is in', async () => {
    const ids = await loadBagItemIds();
    const [white, bench, top, shirt] = ['白百合', '布艺小方凳', '粉白波点吊带', '学院白衬衣'].map((name) => ids.get(name)!);
    const before = giftTagItems('白色', living, 'manna')!;
    // An outfit of the player's own is no gift; the version for neighbors is.
    expect(before.items).toContain('粉白波点吊带');
    await open('白色', { furniture: shelf({ [bench]: 26 }), clothing: shelf({ [top]: 1, [neighborVersionId(shirt)]: 2 }), ingredients: shelf({ [white]: 51 }) });
    expect(rows().slice(0, 2)).toEqual(['布艺小方凳×26', '学院白衬衣×2']);
    expect(rows()[before.items.length]).toBe('白百合×51'); // the first of the flowers guessed by colour
    expect(rows()).toHaveLength(before.items.length + before.inferred.length);
    expect(rows().filter((row) => row.includes('×'))).toHaveLength(3);
  });

  it('says when a number was not read or is an earlier one', async () => {
    const ids = await loadBagItemIds();
    const [first, second] = giftTagItems('水生生物')!.items;
    await open('水生生物', { creatures: shelf({ [ids.get(first)!]: null }, { [ids.get(second)!]: 4 }) });
    expect(rows().slice(0, 2)).toEqual([`${first}×?`, `${second}×4`]);
    const tips = elements().filter((element) => element.getAttribute('data-bag-count') !== null)
      .map((element) => element.getAttribute('aria-label'));
    expect(tips).toEqual(['bag.inBag', 'bag.countOld(count=4)']);
  });

  it('lists them without any count before the first scan', async () => {
    await open('水生生物', {});
    expect(rows()).toEqual([...giftTagItems('水生生物')!.items]);
  });
});

it('counts the bamboo that is cut, which neighbors take, not the plant of the same name', async () => {
  expect((await loadIds()).get('竹子')).toBe(giftItem('竹子')!.id);
});
