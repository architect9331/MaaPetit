/** What the cooking record does in its own way. How it is read and saved, and what comes of two requests at once, it has from all records (`recordStores.test.ts`) */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CookingChanges, CookingRecord } from '@/records/cooking/cookingRecord';
import { accountsOf, forget, toldRecord } from './stubs/accountRecord';

const host = vi.hoisted(() => ({
  records: new Map<string, CookingRecord>(),
  active: 'CN:100001',
  accounts: [] as string[],
  asked: [] as { key: string; changes: CookingChanges }[],
  read: vi.fn(),
  listening: [] as { event: string; refresh: () => void }[],
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/utils/hostClient', async () => {
  const { withChanges } = await import('@/records/cooking/cookingRecordStore');
  return (await import('./stubs/accountRecord')).withRecords({
    read: (_record, account) => host.read(account),
    change: (_record, key, changes) => {
      host.asked.push({ key, changes });
      host.records.set(key, withChanges(host.records.get(key) ?? cooked(), changes));
      return host.read(key);
    },
    watch: (event, refresh) => host.listening.push({ event, refresh }),
  });
});

import { showAccount, useAccounts } from '@/records/account/shownAccount';
import { markDishes, useCookingRecordStore, withChanges } from '@/records/cooking/cookingRecordStore';
import { readDishMarks, saveDishMarks } from '@/records/cooking/dishMarksStore';
import {
  LEGACY_OWNED_STORAGE_KEY,
  OWNED_MIGRATED_STORAGE_KEY,
  collectedRecipeIds,
  dishMarks,
} from '@/records/cooking/collectedRecipes';
import { RECIPES } from '@/catalog/recipes';

const [dishA, dishB, dishC] = RECIPES;
function cooked(more: Partial<CookingRecord> = {}): CookingRecord {
  return { cooking_level: null, recipes: {}, ...more };
}
const collected = (...dishes: { id: string }[]) => cooked({ collected_recipes: { items: dishes.map(({ id }) => id), updated_at: null } });
const store = useCookingRecordStore.getState;
const answer = async (key: string | null) =>
  toldRecord(key ?? host.active, host.records.get(key ?? host.active) ?? cooked(), { accounts: accountsOf(host.accounts, host.active) });
const changes = () => host.asked.map(({ changes }) => changes);

let kept: Map<string, string>;
beforeEach(() => {
  kept = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  });
  host.records.clear();
  Object.assign(host, { active: 'CN:100001', accounts: ['CN:100001', 'CN:100002'], asked: [] });
  host.read.mockReset().mockImplementation(answer);
  forget(useCookingRecordStore);
});
afterEach(() => vi.unstubAllGlobals());

describe('a change on the page, before it is saved', () => {
  it('sets the level and a dish, which is then no more what a scan has read', () => {
    const scanned = cooked({ cooking_level: 3, recipes: { [dishA.id]: { state: 'unlocked', proficiency: 2, source: 'scan', updated_at: 'then' } } });
    const next = withChanges(scanned, { cooking_level: 4, recipes: { [dishA.id]: { state: 'locked', proficiency: 2 }, [dishB.id]: { state: 'unlocked', proficiency: 3 } } });
    expect(next).toMatchObject({
      cooking_level: 4, recipes: { [dishA.id]: { state: 'locked', proficiency: null, source: 'manual' }, [dishB.id]: { state: 'unlocked', proficiency: 3 } },
    });
    expect(Object.keys(withChanges(next, { recipes: { [dishA.id]: null } }).recipes)).toEqual([dishB.id]);
    expect(scanned.cooking_level).toBe(3);
  });

  it('ticks and unticks collected dishes one at a time', () => {
    const next = withChanges(cooked(), { collected_recipes: { [dishA.id]: true, [dishB.id]: true } });
    expect(collectedRecipeIds(next)).toEqual(new Set([dishA.id, dishB.id]));
    expect(withChanges(next, { collected_recipes: { [dishA.id]: false } }).collected_recipes!.items).toEqual([dishB.id]);
    expect(collectedRecipeIds(null).size).toBe(0);
  });

  it('maps old recipe ids', () => {
    expect(collectedRecipeIds(collected({ id: '绵密麦奶' }, { id: '未来的新菜' }))).toEqual(new Set(['绵绵麦奶']));
  });

  it('is asked for only where something is marked otherwise', async () => {
    host.records.set('CN:100001', collected(dishA));
    await markDishes([dishB.id], true); // of nobody yet
    await store().load();
    await markDishes([dishA.id], true);
    await markDishes([dishA.id, dishB.id], true);
    expect(changes()).toEqual([{ collected_recipes: { [dishB.id]: true } }]);
  });
});

describe('moving the old local ticks into the account record', () => {
  const keep = (...ids: string[]) => kept.set(LEGACY_OWNED_STORAGE_KEY, JSON.stringify(ids));
  const movedTo = () => vi.waitFor(() => { const key = kept.get(OWNED_MIGRATED_STORAGE_KEY); expect(key).toBe(host.active); return key; });

  it('migrates once into the current account and leaves other accounts empty', async () => {
    keep(dishA.id, '绵密麦奶', 'unknown');
    await store().load();
    await movedTo();
    expect(host.asked).toEqual([{ key: 'CN:100001', changes: { collected_recipes: { [dishA.id]: true, 绵绵麦奶: true } } }]);
    expect(collectedRecipeIds(store().record)).toEqual(new Set([dishA.id, '绵绵麦奶']));

    await store().load();
    showAccount('CN:100002');
    await store().load();
    expect(host.asked).toHaveLength(1);
    expect(store().record!.collected_recipes ?? null).toBeNull();
  });

  it('does not touch a record that already has its own ticks', async () => {
    keep(dishA.id);
    host.records.set('CN:100001', collected());
    await store().load();
    expect(host.asked).toEqual([]);
  });

  it('moves ticks again once a game account replaces the default record', async () => {
    keep(dishA.id);
    host.active = 'default';
    await store().load();
    await movedTo();
    host.active = 'CN:100003';
    await store().load();
    await movedTo();
    expect(host.asked.map(({ key }) => key)).toEqual(['default', 'CN:100003']);
  });

  it('tries each account once as long as the client is open, when it cannot be saved', async () => {
    keep(dishA.id);
    host.active = 'CN:100004';
    host.read.mockImplementation(async (key) => { if (host.asked.length > 0) throw new Error('disk full'); return answer(key); });
    await store().load();
    await vi.waitFor(() => expect(host.asked).toHaveLength(1));
    host.read.mockImplementation(async (key) => ({ ...await answer(key), collected_recipes: null }));
    await store().load();
    await store().load();
    expect([host.asked.length, kept.has(OWNED_MIGRATED_STORAGE_KEY)]).toEqual([1, false]);
  });
});

describe('the dishes of an account, for whoever does not show it', () => {
  it('are changed one by one, for the account that was named, and the page stays where it is', async () => {
    host.records.set('CN:100002', collected(dishA));
    await store().load();
    await saveDishMarks('CN:100002', { add: [dishB.id], remove: [dishA.id] });
    expect(host.asked).toEqual([{ key: 'CN:100002', changes: { collected_recipes: { [dishB.id]: true, [dishA.id]: false } } }]);
    expect([...(await readDishMarks('CN:100002')).marked]).toEqual([dishB.id]);
    expect((await readDishMarks('CN:100001')).begun).toBe(false);
    expect(useAccounts.getState()).toMatchObject({ picked: null, shown: 'CN:100001' });
    expect(store().record!.accountKey).toBe('CN:100001');
  });

  it('are not asked for when there is nothing to change, and whoever changes them hears why it was not saved', async () => {
    await saveDishMarks('CN:100001', { add: [], remove: [] });
    expect(host.asked).toEqual([]);
    host.read.mockRejectedValue(new Error('offline'));
    await expect(saveDishMarks('CN:100001', { add: [dishA.id], remove: [] })).rejects.toThrow('offline');
    await expect(readDishMarks('CN:100001')).rejects.toThrow('offline');
  });

  it('say since when each is marked, and of an older list only when it was last changed', () => {
    const list = { items: [dishA.id, dishB.id, '绵密麦奶', '未来的新菜'], since: { [dishA.id]: '2026-12-01T00:00:00Z' }, updated_at: '2026-12-20T00:00:00Z' };
    const marks = dishMarks(cooked({ collected_recipes: list }));
    expect([...marks.marked].sort()).toEqual([dishA.id, dishB.id, '绵绵麦奶'].sort());
    expect([dishA.id, dishB.id, '绵绵麦奶', dishC.id].map(marks.since)).toEqual(['2026-12-01T00:00:00Z', '2026-12-20T00:00:00Z', '2026-12-20T00:00:00Z', null]);
    expect(dishMarks(cooked())).toMatchObject({ begun: false, marked: new Set() });
  });
});
