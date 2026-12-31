/**
 * Whoever forgets that a record may not be known. A contributor who knew nothing of all this wrote "worth buying today" for the wishlist, and it called a piece
 * worth buying that was in the backpack: of another account, or from before that could not be read any more. The same code comes out right now,
 * or does not compile. That two accounts are never side by side is in `shownAccount.test.ts`, and what each store does in `recordStores.test.ts`.
 */
import * as React from 'react';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { accountsOf, forget, toldRecord } from './stubs/accountRecord';
import { afterScans } from './stubs/inventory';
import { makeWorkbenchDom } from './stubs/workbenchDom';

const [ANNA, BEN] = ['CN:100000001', 'CN:100000002'];
/** What each account has, by record and account. What is missing cannot be read */
const host = vi.hoisted(() => ({ records: new Map<string, object>(), gate: null as null | Promise<void> }));
vi.mock('@/utils/hostClient', async () => (await import('./stubs/accountRecord')).withRecords({
  read: async (record, account) => {
    const key = account ?? ANNA;
    await host.gate;
    const row = host.records.get(`${record} ${key}`);
    if (!row) throw new Error('offline');
    return toldRecord(key, row, { accounts: accountsOf([ANNA, BEN], ANNA) });
  },
}));

import { furnitureCatalog } from '@/catalog/furnitureCatalog';
import { together, useRecordNotice, type AnyRecord } from '@/records/account/recordNotice';
import { showAccount } from '@/records/account/shownAccount';
import { autoCookServings, planServings } from '@/records/cookingPlan/autoCookServings';
import { DEFAULT_AUTO_COOK_PLAN, slotCandidates } from '@/records/cookingPlan/cookingAutoCookPlan';
import { useIngredientGroupStore } from '@/records/ingredientGroups/ingredientGroupStore';
import { useIngredientGroups } from '@/records/ingredientGroups/useIngredientGroups';
import { loadBackpack, useBackpack } from '@/records/inventory/backpackStore';
import { heldCount } from '@/records/inventory/inventory';
import { useMarksStore } from '@/records/marks/handbookMarksStore';
import { useMarks } from '@/records/marks/useHandbookMarks';
import { useNeighborRecord } from '@/records/neighbors/neighborRecordStore';
import { useWishlistStore } from '@/records/wishlist/wishlistStore';
import i18n, { setLanguage } from '@/i18n';
import { usePurchases, usePurchasesLeft } from '@/records/purchases/purchasesStore';
import { recipeByName } from '@/catalog/handbookCooking';

const [chair, stool] = furnitureCatalog.items.map(({ id }) => String(id));
const DAY = '2026-12-27';
const has = (account: string, ...ids: string[]) => host.records.set(`backpack ${account}`, { inventory: afterScans({ furniture: Object.fromEntries(ids.map((id) => [id, 1])) }) });

/** As he wrote it: it asks what is there, and never whether anybody knows */
function useWorthBuying(ids: readonly string[]) {
  const inventory = useBackpack((state) => state.record?.inventory ?? null);
  const [worth, checkBag] = [new Set<string>(), new Set<string>()];
  for (const id of ids) {
    const { known, possible } = heldCount(inventory, id);
    if (!known) (possible ? checkBag : worth).add(id);
  }
  return { worth: [...worth], checkBag: [...checkBag] };
}

let root: Root;
beforeEach(async () => {
  const dom = makeWorkbenchDom();
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('document', dom.document);
  vi.stubGlobal('window', dom.document.defaultView);
  forget(useBackpack);
  forget(useNeighborRecord);
  forget(useMarksStore);
  forget(useIngredientGroupStore);
  forget(useWishlistStore);
  usePurchases.setState(usePurchases.getInitialState(), true);
  host.records.clear();
  host.gate = null;
  const { createRoot } = await import('react-dom/client');
  root = createRoot(dom.document.body.appendChild(dom.document.createElement('div')) as unknown as HTMLElement);
});
afterEach(async () => {
  await React.act(async () => root.unmount());
  vi.unstubAllGlobals();
});
async function open<T>(use: () => T): Promise<{ readonly now: T }> {
  let now!: T;
  const Page = () => { now = use(); return null; };
  await React.act(async () => root.render(React.createElement(Page)));
  return { get now() { return now; } };
}

describe('what a page says that forgot to ask', () => {
  it('is that a piece may be there, as long as nobody knows the backpack of whom it shows', async () => {
    has(ANNA, chair);
    has(BEN, stool);
    const page = await open(() => useWorthBuying([chair, stool]));
    expect(page.now).toEqual({ worth: [], checkBag: [chair, stool] });
    await React.act(async () => void await loadBackpack());
    expect(page.now).toEqual({ worth: [stool], checkBag: [] });
    // Another account, whose backpack cannot be read, and then can: at no time it goes by that of the one before
    host.records.delete(`backpack ${BEN}`);
    host.records.set(`neighbors ${BEN}`, { found: {}, settled: {}, sent: {} });
    await React.act(async () => { showAccount(BEN); await useNeighborRecord.getState().load(); });
    expect([page.now, useBackpack.getState().error]).toEqual([{ worth: [], checkBag: [chair, stool] }, 'offline']);
    has(BEN, stool);
    await React.act(async () => void await loadBackpack());
    expect(page.now).toEqual({ worth: [chair], checkBag: [] });
    // What was there once: it may have come since
    host.records.delete(`backpack ${BEN}`);
    await React.act(async () => void await loadBackpack());
    expect(page.now).toEqual({ worth: [], checkBag: [chair, stool] });
  });

  it('does not compile where it would take what nobody knows for a number, or for a list', async () => {
    const advice = ({ left, collected }: { left: number; collected: ReadonlySet<string> }) => [left, collected.size];
    /** Never run: this is for the type check */
    const careless = () => {
      const { left } = usePurchasesLeft(DAY);
      const collected = useMarks(furnitureCatalog);
      // @ts-expect-error: nobody knows how many were bought for the neighbors
      advice({ left, collected: new Set<string>() });
      // @ts-expect-error: nobody knows what is collected
      advice({ left: 5, collected });
    };
    expect(careless).toBeTypeOf('function');
    host.records.set(`marks ${ANNA}`, { marks: { furniture: { [chair]: '2026-12-01T00:00:00Z' } }, whole: {} });
    const page = await open(() => [usePurchasesLeft(DAY), useMarks(furnitureCatalog)] as const);
    expect(page.now).toEqual([{ left: null, most: 5, reading: false, notice: expect.objectContaining({ tone: 'error' }) }, new Set([chair])]);
    host.records.set(`neighbors ${ANNA}`, { found: {}, settled: {}, sent: { heyu: { day: DAY, gift: chair, bought: true } } });
    await React.act(async () => void await useNeighborRecord.getState().load());
    expect(page.now[0]).toMatchObject({ left: 4, notice: null });
  });

  it('is that nobody can tell what a group of ingredients is enough for before it was read', async () => {
    const soup = recipeByName.get('时鱼汤')!;
    const [first] = slotCandidates(soup)[0];
    const everything = afterScans({}, Object.fromEntries(slotCandidates(soup).flat().map((id) => [id, [9]])));
    const page = await open(useIngredientGroups);
    const servings = () => {
      const plan = { ...DEFAULT_AUTO_COOK_PLAN, entries: [{ recipe: soup.id, portions: 5, materials: ['group:u-mine', null] }] };
      return [autoCookServings(soup, null, everything, { plan, groups: page.now }).servings, planServings(soup, plan.entries[0], everything, { groups: page.now }).known];
    };
    expect([page.now, servings()]).toEqual([null, [null, null]]);
    host.records.set(`ingredient_groups ${ANNA}`, { groups: [{ id: 'u-mine', name: 'one fish', items: [{ id: first }] }] });
    await React.act(async () => void await useIngredientGroupStore.getState().load());
    expect(servings()).toEqual([9, 9]);
  });
});

describe('what there is to say of a record', () => {
  const both = () => open(() => [useMarksStore, useWishlistStore].map((store) => useRecordNotice(store as AnyRecord)));
  const load = () => React.act(async () => void await Promise.all([useMarksStore, useWishlistStore].map((store) => store.getState().load())));
  const saying = (what: string, name: string, count = 0) => i18n.t(`records.${what}`, { record: i18n.t(`records.names.${name}`), count });

  it('is which one cannot be read, by the name the player has for it, and nothing of what the host said', async () => {
    setLanguage('zh-CN');
    const page = await both();
    await load();
    const said = page.now.map((notice) => notice?.text);
    expect(said).toEqual([saying('unread', 'marks'), saying('unread', 'wishlist')]);
    expect(said.join()).toMatch(/收集标记.*愿望单/);
    // The host is out of reach, and so are all of them
    expect(together([...page.now, null]).map(({ text }) => text)).toEqual([i18n.t('records.unread', { record: '收集标记、愿望单' })]);
    expect([useMarksStore.getState().error, said.some((text) => /offline|API|record=/.test(text!))]).toEqual(['offline', false]);
    for (const record of ['marks', 'wishlist']) host.records.set(`${record} ${ANNA}`, record === 'marks' ? { marks: {}, whole: {} } : { wishes: {}, left_out: 2 });
    await load();
    expect(page.now).toEqual([null, { tone: 'error', text: saying('leftOut', 'wishlist', 2) }]);
    expect(together(page.now)).toEqual([page.now[1]]);
  });

  it('is that it is being read, once that takes longer than a moment, and never that there is nothing', async () => {
    let answer = () => {};
    host.gate = new Promise((done) => { answer = done; });
    host.records.set(`marks ${ANNA}`, { marks: {}, whole: {} });
    host.records.set(`wishlist ${ANNA}`, { wishes: {} });
    const page = await both();
    const reading = [useMarksStore, useWishlistStore].map((store) => store.getState().load());
    expect(page.now).toEqual([null, null]);
    await vi.waitFor(() => expect(page.now.map((notice) => notice?.tone)).toEqual(['wait', 'wait']));
    expect(page.now[0]!.text).toBe(saying('reading', 'marks'));
    await React.act(async () => { answer(); await Promise.all(reading); });
    expect(page.now).toEqual([null, null]);
  });

  it('is that a change was not saved, until the next answer', async () => {
    host.records.set(`marks ${ANNA}`, { marks: {}, whole: {} });
    const page = await both();
    await load();
    // This host saves nothing
    await React.act(async () => void await useMarksStore.getState().change({ ticked: { furniture: { [chair]: true } } }));
    await vi.waitFor(() => expect(page.now[0]).toEqual({ tone: 'warning', text: saying('unsaved', 'marks') }));
    await load();
    expect(page.now[0]).toBeNull();
  });
});
