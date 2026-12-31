import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand';
import { lastRead, type AccountRecord, type AccountRecordState } from '@/records/account/accountRecord';

interface Asked {
  /** The record, and for whom */
  name: string;
  account: string | null;
  /** Not to show it: what does a change for that account start from? */
  toChange?: boolean;
  answer: (view: unknown) => void;
  refuse: (error: Error) => void;
}
/** A host that answers when the test says so, in any order. */
const host = vi.hoisted(() => ({ asked: [] as Asked[], watching: [] as { event: string; changed: () => void }[] }));
vi.mock('@/utils/hostClient', async () => {
  const { askedRecord } = await import('./stubs/accountRecord');
  const ask = (how: string, { record, accountKey, toChange }: { record: string | null; accountKey: string | null; toChange?: boolean }) =>
    new Promise((answer, refuse) => { host.asked.push({ name: `${how} ${record}`, account: accountKey, toChange, answer, refuse }); });
  return {
    apiGet: (path: string) => ask('read', askedRecord(path)),
    apiPost: (_path: string, body: { record: string; accountKey: string }) => ask('change', body),
    watchJournal: (event: string, changed: () => void) => {
      host.watching.push({ event, changed });
      return () => {};
    },
  };
});
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

import { useCookingRecordStore } from '@/records/cooking/cookingRecordStore';
import { loadBackpack, setMaterialCount, useBackpack } from '@/records/inventory/backpackStore';
import { saveIngredientGroup, useIngredientGroupStore } from '@/records/ingredientGroups/ingredientGroupStore';
import { useNeighborRecord } from '@/records/neighbors/neighborRecordStore';
import { useWishlistStore } from '@/records/wishlist/wishlistStore';
import { creatureHandbook } from '@/catalog/handbookCreatures';
import { showAccount, useAccounts } from '@/records/account/shownAccount';
import { tick, useMarksStore } from '@/records/marks/handbookMarksStore';
import { getMaterialByName } from '@/catalog/materialPrices';
import { forget } from './stubs/accountRecord';
import { inventoryOf, told } from './stubs/inventory';

const ACCOUNT = 'CN:100000001';
const WOOD = String(getMaterialByName('碎木')!.id);
const given = (count: number) => ({ heyu: { day: '2026-12-22', gift: `${count}` as const } });

interface RecordStore {
  record: string;
  read: string;
  write: string;
  forget: () => void;
  load: () => Promise<void>;
  state: () => Pick<AccountRecordState<object, never>, 'record' | 'told' | 'error' | 'read'>;
  /** Every record holds one thing here, and all there is to say about it is a number. */
  change: (count: number) => Promise<unknown>;
  view: (count: number) => unknown;
  shown: () => number | null | undefined;
}
const common = <Row, Changes>(name: string, store: StoreApi<AccountRecordState<Row, Changes>>) => ({
  record: name, read: `read ${name}`, write: `change ${name}`,
  forget: () => forget(store), load: () => store.getState().load(), state: () => store.getState() as AccountRecordState<object, never>,
});
const wishlist: RecordStore = {
  ...common('wishlist', useWishlistStore),
  change: (count) => useWishlistStore.getState().change({ 1101: { count } }),
  view: (count) => ({ account_key: ACCOUNT, accounts: [], wishes: { 1101: { count } } }),
  shown: () => useWishlistStore.getState().record?.wishes[1101]?.count,
};
const neighbors: RecordStore = {
  ...common('neighbors', useNeighborRecord),
  change: (count) => useNeighborRecord.getState().change({ sent: given(count) }),
  view: (count) => ({ account_key: ACCOUNT, accounts: [], found: {}, settled: {}, sent: given(count) }),
  shown: () => Number(useNeighborRecord.getState().record?.sent.heyu?.gift),
};
const groups: RecordStore = {
  ...common('ingredient_groups', useIngredientGroupStore),
  change: (count) => saveIngredientGroup('u-a', { name: String(count), items: [] }),
  view: (count) => ({ account_key: ACCOUNT, accounts: [], groups: [{ id: 'u-a', name: String(count), items: [] }] }),
  shown: () => Number(useIngredientGroupStore.getState().record?.groups[0].name),
};
const backpack: RecordStore = {
  ...common('backpack', useBackpack),
  load: loadBackpack,
  change: (count) => setMaterialCount(WOOD, [count]),
  view: (count) => ({ account_key: ACCOUNT, accounts: [], inventory: inventoryOf({ [WOOD]: [count] }) }),
  shown: () => told(useBackpack.getState().record?.inventory)?.items[WOOD].levels[0].count,
};
const cooking: RecordStore = {
  ...common('cooking', useCookingRecordStore),
  change: (count) => useCookingRecordStore.getState().change({ cooking_level: count }),
  view: (count) => ({ account_key: ACCOUNT, accounts: [], cooking_level: count, recipes: {}, collected_recipes: { items: [], updated_at: null } }),
  shown: () => useCookingRecordStore.getState().record?.cooking_level,
};
const CREATURES = [...creatureHandbook.ids];
const marks: RecordStore = {
  ...common('marks', useMarksStore),
  change: (count) => tick(creatureHandbook, { add: CREATURES.slice(0, count), remove: CREATURES.slice(count, 9) }),
  view: (count) => ({
    account_key: ACCOUNT, accounts: [], whole: { creature: true }, marks: { creature: Object.fromEntries(CREATURES.slice(0, count).map((id) => [id, '2026-12-22T00:00:00Z'])) },
  }),
  shown: () => Object.keys(useMarksStore.getState().record?.marks.creature ?? {}).length,
};
const RECORDS = [wishlist, neighbors, groups, backpack, cooking, marks];
/** These show a change before it is saved */
const AT_ONCE = [wishlist, backpack, cooking, marks];

/** The next request of this name, as soon as there is one. */
async function next(name: string): Promise<Asked> {
  for (;;) {
    const at = host.asked.findIndex((asked) => asked.name === name);
    if (at >= 0) return host.asked.splice(at, 1)[0];
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}
async function load({ load, read, view }: RecordStore, count = 1): Promise<void> {
  const loading = load();
  (await next(read)).answer(view(count));
  await loading;
}

const settled = () => new Promise((resolve) => { setTimeout(resolve, 0); });
beforeEach(async () => {
  // Nobody waits any more for what the test before has left open
  for (; host.asked.length; await settled()) for (const { refuse } of host.asked.splice(0)) refuse(new Error('over'));
  vi.clearAllMocks();
  for (const { forget } of RECORDS) forget();
});

describe.each(RECORDS)('$record', (store) => {
  it('is read once more whenever any client changes it', async () => {
    await load(store, 1);
    await load(store, 2);
    for (const { event, changed } of host.watching) if (event === 'account-record-changed') changed();
    (await next(store.read)).answer(store.view(3));
    await vi.waitFor(() => expect(store.shown()).toBe(3));
    expect(host.asked.filter(({ name }) => name === store.read)).toEqual([]);
  });

  it('shows what was read last, whichever answer comes first', async () => {
    const [first, second] = [store.load(), store.load()];
    const [early, late] = [await next(store.read), await next(store.read)];
    late.answer(store.view(2));
    await second;
    early.answer(store.view(1));
    await first;
    expect(store.shown()).toBe(2);
  });

  it('is not known any more when it cannot be read again, and only a page that says so goes on showing what was there', async () => {
    await load(store);
    const { record: before } = store.state();
    const loading = store.load();
    (await next(store.read)).refuse(new Error('offline'));
    await loading;
    expect(store.state()).toMatchObject({ record: null, error: 'offline' });
    expect(lastRead(store.state())).toBe(before);
    await load(store, 2);
    expect([store.shown(), store.state().error, lastRead(store.state()) === store.state().record]).toEqual([2, null, true]);
  });

  it('is changed for the account of the page also while it cannot be read, and shown once that is saved', async () => {
    await load(store);
    const loading = store.load();
    (await next(store.read)).refuse(new Error('offline'));
    await loading;
    const saving = store.change(2);
    const request = await next(store.write);
    expect([request.account, store.state().record]).toEqual([ACCOUNT, null]);
    request.answer(store.view(2));
    await saving;
    expect([store.shown(), store.state().error]).toEqual([2, null]);
  });

  it('shows a change that was saved', async () => {
    await load(store);
    const saving = store.change(2);
    (await next(store.write)).answer(store.view(2));
    await saving;
    expect(store.shown()).toBe(2);
  });

  it('is asked for by the account somebody chose, also after a task, and else by whoever is signed in then', async () => {
    const asks = async () => { const { account, answer } = await next(store.read); answer(store.view(1)); return account; };
    const written = () => { for (const { event, changed } of host.watching) if (event === 'records-written') changed(); };
    void store.load();
    expect(await asks()).toBeNull();
    await vi.waitFor(() => expect(store.shown()).toBe(1));
    written();
    expect(await asks()).toBeNull();
    showAccount(ACCOUNT);
    expect(await asks()).toBe(ACCOUNT);
    written();
    expect(await asks()).toBe(ACCOUNT);
  });

  it('is asked for by a page to show it, and by a flow that names an account for what a change for that one starts from', async () => {
    showAccount(ACCOUNT);
    for (const [ask, account, toChange] of [[store.load, ACCOUNT, false], [() => store.state().read(ACCOUNT), ACCOUNT, true], [() => store.state().read(null), null, false]] as const) {
      const asking = ask();
      const request = await next(store.read);
      expect([request.account, request.toChange]).toEqual([account, toChange]);
      request.answer(store.view(1));
      await asking;
    }
  });
});

describe('what each record does in its own way', () => {
  it('shows a wish, a number, a tick and what is ticked at the stove at once, and anything else when it is saved', async () => {
    for (const store of RECORDS) {
      await load(store);
      const saving = store.change(2);
      const request = await next(store.write);
      expect([store.record, store.shown()]).toEqual([store.record, AT_ONCE.includes(store) ? 2 : 1]);
      request.answer(store.view(2));
      await saving;
    }
  });

  it('changes nothing of an account before its record was read', async () => {
    for (const store of [wishlist, neighbors, backpack, cooking, marks]) expect([store.record, await store.change(1)]).toEqual([store.record, false]);
    expect(host.asked).toEqual([]);
  });

  it('takes back what was not saved and keeps what still is on its way, and says why until the next answer', async () => {
    const { getState } = useCookingRecordStore;
    const answer = (level: number | null, cooked: object) => ({ ...cooking.view(1) as object, cooking_level: level, recipes: cooked });
    const soup = { 时鱼汤: { state: 'unlocked', proficiency: 1, source: 'manual', updated_at: null } } as const;
    await load(cooking);
    const [refused, saving] = [cooking.change(5), getState().change({ recipes: { 时鱼汤: { state: 'unlocked', proficiency: 1 } } })];
    expect(getState().record).toMatchObject({ cooking_level: 5, recipes: soup });
    (await next(cooking.write)).refuse(new Error('disk full'));
    expect(await refused).toBe(false);
    expect(getState().unsaved).toBe('disk full');
    (await next(cooking.write)).answer(answer(1, soup));
    expect(await saving).toBe(true);
    expect(getState().record).toMatchObject({ cooking_level: 1, recipes: soup });
    (await next(cooking.read)).answer(answer(1, soup));
    await vi.waitFor(() => expect(getState()).toMatchObject({ unsaved: 'disk full', record: { cooking_level: 1, recipes: soup } }));
    expect(toast.error).not.toHaveBeenCalled();
    await load(cooking);
    expect(getState().unsaved).toBeNull();
  });

  it('goes on with the account it shows when the one that was chosen cannot be read', async () => {
    const { getState } = useCookingRecordStore;
    await load(cooking);
    showAccount('CN:100000002');
    (await next(cooking.read)).refuse(new Error('offline'));
    await settled();
    expect(useAccounts.getState()).toMatchObject({ picked: 'CN:100000002', shown: ACCOUNT });
    expect(getState()).toMatchObject({ error: 'offline', record: null, told: { accountKey: ACCOUNT } });
    const saving = cooking.change(5);
    const write = await next(cooking.write);
    write.answer(cooking.view(5));
    await saving;
    expect([write.account, cooking.shown(), getState().error]).toEqual([ACCOUNT, 5, null]);
  });

  it('is read after all that was saved before, for whoever does not show it, and shown to nobody', async () => {
    await load(neighbors);
    const saving = neighbors.change(2);
    const reading = useNeighborRecord.getState().read(null);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(host.asked.map(({ name }) => name)).toEqual([neighbors.write]);
    (await next(neighbors.write)).answer(neighbors.view(2));
    await saving;
    (await next(neighbors.read)).answer({ ...neighbors.view(7) as object, account_key: 'CN:100000002' });
    expect(await reading).toMatchObject({ accountKey: 'CN:100000002', sent: given(7) });
    expect([useNeighborRecord.getState().record?.accountKey, neighbors.shown()]).toEqual([ACCOUNT, 2]);
  });

  it('tells at once that a change to the neighbors was not saved, and reads them again, for the file may be broken', async () => {
    await load(neighbors);
    const refused = neighbors.change(2);
    (await next(neighbors.write)).refuse(new Error('disk full'));
    expect(await refused).toBe(false);
    await vi.waitFor(() => expect(toast.error).toHaveBeenCalledOnce());
    (await next(neighbors.read)).refuse(new Error('broken'));
    await vi.waitFor(() => expect(useNeighborRecord.getState().error).toBe('broken'));
    expect(lastRead(useNeighborRecord.getState())?.sent).toEqual(given(1));
    await load(neighbors, 3);
    expect([neighbors.shown(), useNeighborRecord.getState().error]).toEqual([3, null]);
  });

  it('is read and changed by a flow for an account that no page shows: it hears why that failed, and the pages stay as they are', async () => {
    const OTHER = 'CN:100000002';
    const of = (key: string, count: number) => ({ ...neighbors.view(count) as object, account_key: key });
    await load(neighbors);
    const { read, save } = useNeighborRecord.getState();
    const reading = read(OTHER);
    (await next(neighbors.read)).answer(of(OTHER, 7));
    expect((await reading).sent.heyu?.gift).toBe('7');
    const saving = save(OTHER, { sent: given(8) });
    (await next(neighbors.write)).answer(of(OTHER, 8));
    expect(await saving).toMatchObject({ accountKey: OTHER, sent: given(8) });
    const refused = save(OTHER, { sent: given(9) });
    (await next(neighbors.write)).refuse(new Error('disk full'));
    await expect(refused).rejects.toThrow('disk full');
    expect([neighbors.shown(), useNeighborRecord.getState().record?.accountKey, toast.error.mock.calls, host.asked]).toEqual([1, ACCOUNT, [], []]);
  });

  it('does not go back to an account the player has just left, whatever comes in late', async () => {
    const of = (key: string, count: number) => ({ ...neighbors.view(count) as object, account_key: key });
    const OTHER = 'CN:100000002';
    await load(neighbors);
    const saving = neighbors.change(2);
    const write = await next(neighbors.write);
    showAccount(OTHER);
    write.answer(of(ACCOUNT, 2));
    expect(await saving).toBe(true);
    (await next(neighbors.read)).answer(of(OTHER, 7));
    await settled();
    expect([useNeighborRecord.getState().record?.accountKey, neighbors.shown()]).toEqual([OTHER, 7]);
    // Two accounts asked for: the answer for the first one is not shown on the way.
    showAccount(ACCOUNT);
    showAccount(OTHER);
    const [early, late] = [await next(neighbors.read), await next(neighbors.read)];
    early.answer(of(ACCOUNT, 3));
    await settled();
    expect([useNeighborRecord.getState().record?.accountKey, neighbors.shown()]).toEqual([OTHER, 7]);
    late.answer(of(OTHER, 8));
    await settled();
    expect(neighbors.shown()).toBe(8);
  });

  it('has nothing to say of what is in a record that was not read, and a page that forgets to ask does not compile', async () => {
    // @ts-expect-error: nobody knows them yet
    const forgets = () => useNeighborRecord.getState().record.sent;
    expect(forgets).toThrow();
    const said = () => { const { record, error } = useNeighborRecord.getState(); return [record?.sent, error]; };
    expect(said()).toEqual([undefined, null]);
    const fails = async () => { const loading = neighbors.load(); (await next(neighbors.read)).refuse(new Error('offline')); await loading; };
    await fails();
    expect(said()).toEqual([undefined, 'offline']);
    await load(neighbors, 3);
    expect(said()).toEqual([given(3), null]);
    await fails();
    expect([...said(), lastRead(useNeighborRecord.getState())?.sent]).toEqual([undefined, 'offline', given(3)]);
  });

  it('does not show the backpack of somebody who has left the game, however late a change to it is answered', async () => {
    const OTHER = 'CN:100000002';
    const of = (key: string, count: number) => ({ ...backpack.view(count) as object, account_key: key });
    await load(backpack);
    const loading = backpack.load(); // the other one signed in
    const read = await next(backpack.read);
    const saving = backpack.change(2);
    const write = await next(backpack.write);
    read.answer(of(OTHER, 7));
    write.answer(of(ACCOUNT, 2));
    await Promise.all([loading, saving]);
    expect([useBackpack.getState().record?.accountKey, backpack.shown()]).toEqual([OTHER, 7]);
  });

  it('says that the wishlist could not be read until it can', async () => {
    const loading = wishlist.load();
    (await next(wishlist.read)).refuse(new Error('offline'));
    await loading;
    expect(useWishlistStore.getState()).toMatchObject({ error: 'offline', record: null });
    await load(wishlist);
    expect(useWishlistStore.getState().error).toBeNull();
  });

  it('says so when a wish was not saved, and shows again what is on the list, until the host answers something', async () => {
    await load(wishlist);
    const refused = wishlist.change(2);
    (await next(wishlist.write)).refuse(new Error('disk full'));
    expect(await refused).toBe(false);
    (await next(wishlist.read)).answer(wishlist.view(1));
    await vi.waitFor(() => expect(useWishlistStore.getState()).toMatchObject({ unsaved: 'disk full', record: { wishes: { 1101: { count: 1 } } } }));
    expect(toast.error).not.toHaveBeenCalled();
    await load(wishlist);
    expect(useWishlistStore.getState().unsaved).toBeNull();
  });

  it('undoes a wish for the account it was made for, and goes on showing the one that is there now', async () => {
    await load(wishlist);
    const [saving, mine] = [useWishlistStore.getState().change({ 1101: null }, 'CN:100000002'), wishlist.shown()];
    const { answer } = await next(wishlist.write);
    answer({ ...wishlist.view(5) as object, account_key: 'CN:100000002' });
    expect(await saving).toBe(true);
    expect([mine, wishlist.shown(), useWishlistStore.getState().record?.accountKey]).toEqual([1, 1, ACCOUNT]);
  });

  it('counts the entries that could not be read', async () => {
    const loading = wishlist.load();
    (await next(wishlist.read)).answer({ ...wishlist.view(1) as object, left_out: 2 });
    await loading;
    expect([useWishlistStore.getState().record?.leftOut, wishlist.shown()]).toEqual([2, 1]);
    await load(wishlist);
    expect(useWishlistStore.getState().record?.leftOut).toBe(0);
  });

  it('tells whoever saves a group why it was not saved, and keeps the groups', async () => {
    await load(groups);
    const saving = groups.change(2);
    (await next(groups.write)).refuse(new Error('disk full'));
    await expect(saving).rejects.toThrow('disk full');
    expect([groups.shown(), useIngredientGroupStore.getState().error]).toEqual([1, null]);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('says why the groups could not be read until they can', async () => {
    const loading = groups.load();
    (await next(groups.read)).refuse(new Error('offline'));
    await loading;
    expect(useIngredientGroupStore.getState()).toMatchObject({ record: null, error: 'offline' });
    await load(groups);
    expect(useIngredientGroupStore.getState().error).toBeNull();
  });
});
