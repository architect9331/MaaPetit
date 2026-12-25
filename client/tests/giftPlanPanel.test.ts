import * as React from 'react';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '@/i18n';
import type { NeighborChanges } from '@/services/neighborRecordService';
import { neighborById } from '@/utils/handbookNeighbors';
import { loadLivingEntries } from '@/utils/livingLookup';
import { makeWorkbenchDom, type WorkbenchElement } from './stubs/workbenchDom';

type Found = Record<string, Record<string, Record<string, boolean>>>;
const host = vi.hoisted(() => ({
  found: {} as Record<string, Record<string, Record<string, boolean>>>,
  settled: {} as Record<string, boolean>,
  sent: {} as Record<string, { day: string; gift: string | null }>,
  bag: {} as Record<string, Record<string, number | null>>,
  account: 'default',
  ingredients: null as { items: Record<string, number[]> } | null,
}));
vi.mock('@/components/handbook/HandbookItemIcon', () => ({ HandbookItemIcon: () => null }));
vi.mock('@/services/neighborRecordService', () => {
  const view = () => structuredClone({ account_key: 'default', found: host.found, settled: host.settled, sent: host.sent });
  const put = (target: Record<string, unknown>, changes: Readonly<Record<string, unknown>> = {}) => {
    for (const [id, value] of Object.entries(changes)) if (value === null) delete target[id]; else target[id] = value;
  };
  return {
    fetchNeighborRecord: async () => view(),
    updateNeighborRecord: async (_: string, { found, settled, sent }: NeighborChanges) => {
      put(host.settled, settled);
      put(host.sent, sent);
      for (const [id, kinds] of Object.entries(found ?? {})) for (const [kind, names] of Object.entries(kinds)) put((host.found[id] ??= {})[kind] ??= {}, names);
      return view();
    },
  };
});
vi.mock('@/services/backpackService', () => {
  const view = () => ({
    selected_key: host.account, active_key: null, ingredients: structuredClone(host.ingredients),
    sections: Object.fromEntries(Object.entries(host.bag).map(([key, items]) => [key, { items: { ...items }, unknown: 0, source: 'scan', updated_at: '2026-12-23T09:00:00Z' }])),
  });
  return {
    fetchBackpack: async () => view(),
    editBackpack: async (_: string, { ingredients, ...changes }: Record<string, Record<string, number | null>> & { ingredients?: Record<string, number[]> }) => {
      Object.assign(host.ingredients?.items ?? {}, ingredients);
      for (const [key, items] of Object.entries(changes)) for (const [id, count] of Object.entries(items)) if (count === null) delete host.bag[key][id]; else host.bag[key][id] = count;
      return view();
    },
    saveBackpackScan: vi.fn(),
  };
});
vi.mock('@/services/cuisineRecordService', () => ({ fetchCuisineRecord: async () => { throw new Error('none'); }, updateCuisineRecord: vi.fn() }));

import { NeighborWorkbenchModal } from '@/components/NeighborWorkbenchModal';
import { changeHeld, loadBagShelves, useBag } from '@/services/bagService';
import { petitServerDayKey } from '@/stores/accountStateStore';
import { useAppStore } from '@/stores/appStore';
import { useGiftPlanStore } from '@/stores/giftPlanStore';
import { useNeighborRecord } from '@/stores/neighborRecordStore';

/** Everything of a neighbor found out, but for these. */
function allBut(id: string, hidden: string[]): Found[string] {
  const { gifts } = neighborById.get(id)!;
  return Object.fromEntries(Object.entries(gifts).map(([kind, list]) => [kind, Object.fromEntries(list.map(({ name }) => [name, !hidden.includes(name)]))]));
}

let dom: ReturnType<typeof makeWorkbenchDom>;
let root: Root;
beforeEach(async () => {
  setLanguage('zh-CN');
  // 竹子 ×2, 旷野木栅栏 ×3, 安全护栏 ×1 (black and yellow)
  Object.assign(host, { found: {}, settled: {}, sent: {}, account: 'default', ingredients: null, bag: { planting: { 30109: 2 }, furniture: {} } });
  for (const [name, count] of [['旷野木栅栏', 3], ['安全护栏', 1]] as const) host.bag.furniture[String((await loadLivingEntries()).get(name)!.item.id)] = count;
  useNeighborRecord.setState({ accountKey: null, found: {}, settled: {}, sent: {}, saveFailed: false });
  useBag.setState({ account: null, shelves: {}, ingredients: null });
  useGiftPlanStore.setState({ goal: 'cost', giveLast: true, skipped: { day: '', items: {} } });
  dom = makeWorkbenchDom();
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
    removeItem: (key: string) => { store.delete(key); },
  });
  vi.stubGlobal('React', React);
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

const elements = (within?: WorkbenchElement) => (within ?? dom.document.body).elements() as WorkbenchElement[];
const marked = (name: string, value?: string, within?: WorkbenchElement) =>
  elements(within).find((element) => (value === undefined ? element.getAttribute(name) !== null : element.getAttribute(name) === value));
const click = (element: WorkbenchElement) => React.act(async () => { element.click(); await new Promise((done) => setTimeout(done, 0)); });
const card = (id: string) => marked('data-gift-for', id)!;
const gift = (id: string) => marked('data-gift', undefined, card(id))?.getAttribute('data-gift');

async function show() {
  await React.act(async () => root.render(React.createElement(NeighborWorkbenchModal, { open: true, variant: 'page', onClose: vi.fn(), onSearchAggregator: vi.fn() })));
  await click(elements().find((element) => element.localName === 'button' && element.textContent === '礼物推荐')!);
  await React.act(async () => { await loadLivingEntries(); await new Promise((done) => setTimeout(done, 20)); });
}

describe('what to give today', () => {
  it('has a card for whoever moved in, and only names the others', async () => {
    Object.assign(host, { settled: { yunguo: true, harpeno: false }, found: { yunguo: allBut('yunguo', ['竹子', '黑色']) } });
    await show();
    expect(gift('yunguo')).toBe('竹子');
    expect(card('yunguo').textContent).toContain('新喜好 · 竹子');
    // What to try first is above the gift of the same neighbor.
    const lines = elements(card('yunguo')).filter((element) => ['data-gift-test', 'data-gift'].some((name) => element.getAttribute(name) !== null));
    expect(lines.map((element) => element.getAttribute('data-gift-test') ?? element.getAttribute('data-gift'))).toEqual(['黑色', '竹子']);
    expect(lines[0].textContent).toMatch(/安全护栏.*先试反感，会退回 · 黑色/);
    expect(marked('data-gift-for', 'harpeno')).toBeUndefined();
    expect(marked('data-gift-away')!.textContent).toContain('哈佩诺');
    await click(marked('data-gift-away')!.elements('button')[0] as WorkbenchElement);
    expect(host.settled.harpeno).toBe(true);
    // Nothing is known about their preferences, so nothing is called new.
    expect(card('harpeno').textContent).toContain('还没有喜好记录');
    expect(card('harpeno').textContent).not.toContain('新喜好');
  });

  it('counts everyone the scan saw as met, moved in or not', async () => {
    Object.assign(host, { settled: { yunguo: true, harpeno: false } });
    await show();
    expect(JSON.parse(localStorage.getItem('maapetit-neighbor-met-v1')!).sort()).toEqual(['harpeno', 'yunguo']);
  });

  it('lists the outfits to prepare on their own, also for whoever got a gift today', async () => {
    const day = petitServerDayKey(Date.now(), useAppStore.getState().gameServer);
    Object.assign(host, {
      settled: { manna: true, yunguo: true }, sent: { manna: { day, gift: null } },
      found: { manna: allBut('manna', ['拖鞋']), yunguo: allBut('yunguo', []) },
    });
    await show();
    expect(marked('data-gift-given', 'manna')).toBeDefined();
    const later = elements().filter((element) => element.getAttribute('data-gift-later') !== null);
    expect(later.map((element) => element.getAttribute('data-gift-later'))).toEqual(['拖鞋']);
    expect(later[0].textContent).toContain('还差「拖鞋」');
    expect(card('yunguo').textContent).not.toContain('还差');

    // Whether the player has it is marked right here, in the same list the outfit handbook uses.
    const own = () => marked('data-gift-own', undefined, marked('data-gift-later', '拖鞋'))!;
    const id = own().getAttribute('data-gift-own');
    const collected = () => JSON.parse(localStorage.getItem('maapetit-clothing-owned-v1') ?? '[]') as string[];
    expect([own().getAttribute('aria-pressed'), own().textContent]).toEqual(['false', '普通款未收集']);
    await click(own());
    expect(collected()).toEqual([id]);
    expect([own().getAttribute('data-gift-own'), own().getAttribute('aria-pressed'), own().textContent]).toEqual([id, 'true', '普通款已收集']);
    await click(own());
    expect(collected()).toEqual([]);
  });

  it('gives the Neighbor outfit that was bought before anything that costs something', async () => {
    const id = Number((await loadLivingEntries()).get('眠月睡袍')!.item.id);
    Object.assign(host, { settled: { medowlyn: true }, found: { medowlyn: allBut('medowlyn', ['眠月睡袍', '毛绒天空玩偶', '杂草']) } });
    host.bag.planting = { 30101: 5 };
    host.bag.clothing = { [id]: 1 };
    await show();
    expect(gift('medowlyn')).not.toBe('眠月睡袍'); // the player's own version cannot be given
    host.bag.clothing = { [id + 1100000]: 1 };
    await React.act(async () => { await loadBagShelves(); });
    expect(gift('medowlyn')).toBe('眠月睡袍');
    expect(marked('data-gift-from', undefined, card('medowlyn'))!.textContent).toBe('背包 ×1500 碎钱');
  });

  it('lists the cheapest outfit that would do, of those the player has', async () => {
    const living = await loadLivingEntries();
    const id = (name: string) => String(living.get(name)!.item.id);
    Object.assign(host, { settled: { dorjelang: true }, found: { dorjelang: allBut('dorjelang', ['浪漫']) } });
    localStorage.setItem('maapetit-clothing-owned-v1', JSON.stringify([id('星野之境礼服裙'), id('眠月睡袍')]));
    await show();
    const row = marked('data-gift-later', '浪漫')!;
    expect(row.textContent).toContain('眠月睡袍');
    expect(row.textContent).toContain(`友邻版 ${living.get('眠月睡袍')!.item.neighborPrice} 碎钱`);
  });

  it('asks for slippers that do not count as something found out before', async () => {
    const living = await loadLivingEntries();
    const black = living.get('黑色暖绒拖鞋')!.item.id;
    localStorage.setItem('maapetit-clothing-owned-v1', JSON.stringify([String(black)]));
    // The version for Neighbors is even there, but it counts as black.
    host.bag.clothing = { [black + 1100000]: 1 };
    Object.assign(host, { settled: { manna: true }, found: { manna: allBut('manna', ['拖鞋']) } });
    await show();
    const id = marked('data-gift-own', undefined, marked('data-gift-later', '拖鞋'))!.getAttribute('data-gift-own');
    const { colors } = [...living.values()].find(({ catalog, item }) => catalog.id === 'clothing' && String(item.id) === id)!.item;
    expect(colors).toBeDefined();
    expect(colors!.filter((color) => ['黑色', '白色'].includes(color))).toEqual([]);
    expect(marked('data-gift', '黑色暖绒拖鞋')?.textContent ?? '').not.toContain('新喜好');
  });

  it('keeps to the outfit it lists when that turns out not to be there', async () => {
    const slippers = [...(await loadLivingEntries()).values()].filter(({ catalog, item }) => catalog.id === 'clothing' && item.name.endsWith('暖绒拖鞋'));
    const ids = slippers.map(({ item }) => String(item.id));
    expect(ids.length).toBeGreaterThan(1);
    localStorage.setItem('maapetit-clothing-owned-v1', JSON.stringify(ids));
    Object.assign(host, { settled: { manna: true }, found: { manna: allBut('manna', ['拖鞋']) } });
    await show();
    const own = () => marked('data-gift-own', undefined, marked('data-gift-later', '拖鞋'))!;
    const id = own().getAttribute('data-gift-own');
    expect(own().getAttribute('aria-pressed')).toBe('true');
    await click(own());
    expect([own().getAttribute('data-gift-own'), own().getAttribute('aria-pressed')]).toEqual([id, 'false']);
  });

  it('takes what was given out of the backpack and notes what was found out, and undoes both', async () => {
    Object.assign(host, { settled: { yunguo: true }, found: { yunguo: allBut('yunguo', ['竹子']) } });
    await show();
    await click(marked('data-gift-give', undefined, card('yunguo'))!);
    expect(host.sent.yunguo).toMatchObject({ gift: '竹子', day: expect.stringMatching(/^\d{4}-\d\d-\d\d$/) });
    expect(host.found.yunguo.love.竹子).toBe(true);
    expect(host.bag.planting[30109]).toBe(1);
    const given = marked('data-gift-given', 'yunguo')!;
    expect(given.textContent).toContain('今天送了竹子');
    await click(given.elements('button')[0] as WorkbenchElement);
    expect(host.sent).toEqual({});
    expect(host.found.yunguo.love.竹子).toBe(false);
    expect(host.bag.planting[30109]).toBe(2);
    expect(gift('yunguo')).toBe('竹子');
  });

  it('only notes the day when something else was given', async () => {
    Object.assign(host, { settled: { yunguo: true }, found: { yunguo: allBut('yunguo', ['竹子']) } });
    await show();
    await click(marked('data-gift-sent', undefined, card('yunguo'))!);
    expect(host.sent.yunguo.gift).toBeNull();
    expect([host.found.yunguo.love.竹子, host.bag.planting[30109]]).toEqual([false, 2]);
    expect(marked('data-gift-given', 'yunguo')!.textContent).toContain('今天送过了');
  });

  it('puts an ingredient back with the stars it had', async () => {
    host.ingredients = { items: { 1: [0, 0, 1], 2: [2, 0, 0] } };
    await loadBagShelves();
    for (const id of ['1', '2']) expect([await changeHeld(id, -1), await changeHeld(id, 1)]).toEqual([true, true]);
    expect(host.ingredients.items).toEqual({ 1: [0, 0, 1], 2: [2, 0, 0] });
  });

  it('leaves out the backpack of another account, and says so', async () => {
    Object.assign(host, { account: 'CN:100000002', settled: { yunguo: true }, found: { yunguo: allBut('yunguo', ['竹子']) } });
    await show();
    expect(marked('data-gift-other-account')!.textContent).toContain('另一个账号');
    expect(gift('yunguo')).not.toBe('竹子');
    expect(marked('data-gift-no-bag')).toBeUndefined();
  });

  it('forgets on the next day who was given something', async () => {
    Object.assign(host, { settled: { yunguo: true }, found: { yunguo: allBut('yunguo', []) }, sent: { yunguo: { day: '2020-01-01', gift: '竹子' } } });
    await show();
    expect(card('yunguo')).toBeDefined();
    expect(marked('data-gift-given')).toBeUndefined();
  });

  it('suggests another thing when asked, and notes a dislike that was tried', async () => {
    Object.assign(host, { settled: { yunguo: true, tika: true }, found: { yunguo: allBut('yunguo', ['黑色']), tika: allBut('tika', ['木制']) } });
    await show();
    expect(gift('tika')).toBe('旷野木栅栏');
    await click(marked('data-gift-another', undefined, card('tika'))!);
    expect(gift('tika')).not.toBe('旷野木栅栏');
    await click(marked('data-gift-tried', undefined, card('yunguo'))!);
    expect(host.found.yunguo.dislike.黑色).toBe(true);
    expect(marked('data-gift-test')).toBeUndefined();
  });
});
