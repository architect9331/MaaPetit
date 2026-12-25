import { describe, expect, it, vi } from 'vitest';

import sample from './fixtures/cuisine-record-sample.json';
import type { CuisineRecord, CuisineRecordView } from '@/records/cuisineRecordService';
import { applyPatch } from '@/records/cuisineRecordStore';
import { CUISINE_RECIPES } from '@/catalog/cuisineRecipes';
import { cookingDetails } from '@/catalog/handbookCooking';
import {
  EMPTY_STATUS_FILTERS,
  canCookFromInventory,
  getRecipeStatus,
  matchesStatusFilters,
  uncookedReason,
  type StatusFilters,
} from '@/records/cuisineRecipeStatus';

const recipe = (name: string) => CUISINE_RECIPES.find((entry) => entry.name === name)!;
const record = (overrides: Partial<CuisineRecord> = {}): CuisineRecord => ({
  schema_version: 1,
  cooking_level: null,
  recipes: {},
  inventory: null,
  updated_at: null,
  ...overrides,
});
const stock = (items: Record<string, number[]>) => ({ items, source: 'manual' as const, updated_at: null });

describe('recipe status', () => {
  it('prefers the record, then the collection, then the cooking level, else unknown', () => {
    const noodles = recipe('乡蔬小麦面'); // unlocks at cooking level 3
    expect(getRecipeStatus(noodles, null)).toMatchObject({ status: 'unknown', basis: 'none', unlockLevel: 3 });
    expect(getRecipeStatus(noodles, record({ cooking_level: 2 }))).toMatchObject({ status: 'locked', basis: 'level' });
    expect(getRecipeStatus(noodles, record({ cooking_level: 3 }))).toMatchObject({ status: 'unlocked', basis: 'level' });
    // a collected dish has been cooked, so it is unlocked whatever the level says
    expect(getRecipeStatus(noodles, record({ cooking_level: 1 }), true)).toMatchObject({ status: 'unlocked', basis: 'album' });
    const manual = record({
      cooking_level: 1,
      recipes: { [noodles.id]: { state: 'unlocked', proficiency: 4, source: 'manual', updated_at: null } },
    });
    expect(getRecipeStatus(noodles, manual, false)).toEqual({ status: 'unlocked', proficiency: 4, basis: 'record', unlockLevel: 3 });
  });

  it('gives dishes outside the recipe list no unlock or proficiency', () => {
    for (const name of ['奇迹盛宴丰年饭', '家常什锦砂锅', '神秘的菜']) {
      const dish = recipe(name);
      const manual = record({ recipes: { [dish.id]: { state: 'locked', proficiency: null, source: 'manual', updated_at: null } } });
      expect(getRecipeStatus(dish, manual, true)).toEqual({ status: 'na', proficiency: null, basis: 'kind', unlockLevel: null });
    }
    const info = getRecipeStatus(recipe('奇迹盛宴丰年饭'), null);
    expect(matchesStatusFilters({ ...EMPTY_STATUS_FILTERS, unlock: ['unknown'] }, info, null, false)).toBe(false);
    expect(matchesStatusFilters(EMPTY_STATUS_FILTERS, info, null, false)).toBe(true);
  });

  it('never infers neighbor or quest recipes from the cooking level', () => {
    expect(getRecipeStatus(recipe('竹香苹果冰'), record({ cooking_level: 99 }))).toMatchObject({ status: 'unknown', unlockLevel: null });
    expect(getRecipeStatus(recipe('竹香苹果冰'), record(), true)).toMatchObject({ status: 'unlocked', basis: 'album' });
  });
});

describe('cooking from inventory', () => {
  it('needs one unit per slot, so a material used twice needs two', () => {
    const soup = recipe('时鱼汤'); // two fish slots
    expect(canCookFromInventory(soup, null)).toBeNull();
    expect(canCookFromInventory(soup, stock({ 41002: [1, 0, 0] }))).toBe(false);
    expect(canCookFromInventory(soup, stock({ 41002: [0, 1, 1] }))).toBe(true);
    expect(canCookFromInventory(soup, stock({ 41002: [1], 41006: [0, 0, 1] }))).toBe(true);
  });

  it('counts an unread stack neither as none nor as stock', () => {
    const soup = recipe('时鱼汤'); // two fish slots
    // One fish read; a white stack whose icon was not read could be the second one.
    const unread = { ...stock({ 41002: [1, 0, 0] }), unresolved: [{ rank: 0 as const, stars: 1, count: 3 }] };
    expect(canCookFromInventory(soup, unread)).toBeNull();
    // No fish the soup takes is blue, so a blue stack cannot help: the soup is short for sure.
    const blue = { ...stock({ 41002: [1, 0, 0] }), unresolved: [{ rank: 1 as const, stars: 1, count: 3 }] };
    expect(canCookFromInventory(soup, blue)).toBe(false);
    // Enough was read: unread stacks do not matter.
    expect(canCookFromInventory(soup, { ...unread, items: { 41002: [2, 0, 0] } })).toBe(true);
    // A missed slot could be anything; a named stack with no count could hold any number.
    const missed = { ...stock({ 41002: [1, 0, 0] }), unresolved: [{ rank: null, stars: 0, count: null }] };
    expect(canCookFromInventory(soup, missed)).toBeNull();
    const uncounted = { ...stock({ 41002: [1, 0, 0] }), unresolved: [{ rank: 0 as const, stars: 2, count: null, material: '41002' }] };
    expect(canCookFromInventory(soup, uncounted)).toBeNull();
  });

  it('never calls a dish short when the scan did not cover the whole list', () => {
    const soup = recipe('时鱼汤');
    const partial = { ...stock({ 41002: [1, 0, 0] }), coverage: 'partial' as const, carried: { 41006: [5] }, carried_at: null };
    expect(canCookFromInventory(soup, partial)).toBeNull(); // carried counts are not stock either
    expect(canCookFromInventory(soup, { ...partial, items: { 41002: [2, 0, 0] } })).toBe(true);
  });

  it('gives up at once when one slot has nothing, without trying the other slots first', () => {
    // 前三格分别有 14、79、24 种候选，最后一格只有一种
    const curry = recipe('梦幻蒜蓉海鲜咖');
    const slots = cookingDetails[curry.name]!.slotItems!;
    const last = new Set(slots[3]);
    const items = Object.fromEntries(
      slots.slice(0, 3).flat().filter((id) => !last.has(id)).map((id) => [id, [9]]),
    );
    const lookups = vi.spyOn(Map.prototype, 'get');
    try {
      expect(canCookFromInventory(curry, stock(items))).toBe(false);
      expect(lookups.mock.calls.length).toBeLessThan(1000);
    } finally {
      lookups.mockRestore();
    }
    expect(canCookFromInventory(curry, stock({ ...items, [slots[3][0]]: [1] }))).toBe(true);
  });

  it('cannot judge dishes without slot candidates', () => {
    const feast = CUISINE_RECIPES.find((entry) => entry.ingredients.length === 0)!;
    expect(canCookFromInventory(feast, stock({ 41002: [9, 9, 9] }))).toBeNull();
  });

  it('reads the sample record format', () => {
    const data = sample as unknown as CuisineRecord;
    expect(data.schema_version).toBe(1);
    for (const [id, counts] of Object.entries(data.inventory!.items)) {
      expect(id).toMatch(/^\d+$/);
      expect(counts.length).toBeGreaterThanOrEqual(1);
      expect(counts.length).toBeLessThanOrEqual(3);
    }
    expect(canCookFromInventory(recipe('菌菇汤'), data.inventory)).toBe(true);
    expect(getRecipeStatus(recipe('菌菇汤'), data)).toMatchObject({ status: 'unlocked', proficiency: 2 });
  });
});

describe('status filters', () => {
  const locked = getRecipeStatus(recipe('乡蔬小麦面'), record({ cooking_level: 1 }));
  const perfect = getRecipeStatus(
    recipe('菌菇汤'),
    record({ recipes: { [recipe('菌菇汤').id]: { state: 'unlocked', proficiency: 4, source: 'manual', updated_at: null } } }),
  );
  const noTier = getRecipeStatus(recipe('菌菇汤'), record(), true);
  const filters = (patch: Partial<StatusFilters>): StatusFilters => ({ ...EMPTY_STATUS_FILTERS, ...patch });

  it('matches everything when nothing is selected', () => {
    expect(matchesStatusFilters(EMPTY_STATUS_FILTERS, locked, null, false)).toBe(true);
  });

  it('combines several unlock states', () => {
    const f = filters({ unlock: ['locked', 'unknown'] });
    expect(matchesStatusFilters(f, locked, null, false)).toBe(true);
    expect(matchesStatusFilters(f, perfect, null, false)).toBe(false);
  });

  it('limits proficiency to unlocked dishes, with a choice for no tier', () => {
    expect(matchesStatusFilters(filters({ proficiency: [3, 4] }), perfect, null, false)).toBe(true);
    expect(matchesStatusFilters(filters({ proficiency: [3, 4] }), noTier, null, false)).toBe(false);
    expect(matchesStatusFilters(filters({ proficiency: ['none'] }), noTier, null, false)).toBe(true);
    expect(matchesStatusFilters(filters({ proficiency: ['none'] }), locked, null, false)).toBe(false);
  });

  it('keeps cookable and collection as separate switches', () => {
    // the stock check ignores the lock, so it can find dishes that only need unlocking
    expect(matchesStatusFilters(filters({ cookableOnly: true }), locked, true, false)).toBe(true);
    expect(matchesStatusFilters(filters({ unlock: ['locked'], cookableOnly: true }), locked, true, false)).toBe(true);
    expect(matchesStatusFilters(filters({ unlock: ['locked'], cookableOnly: true }), locked, false, false)).toBe(false);
    expect(matchesStatusFilters(filters({ cookableOnly: true }), perfect, true, false)).toBe(true);
    expect(matchesStatusFilters(filters({ uncollectedOnly: true }), perfect, null, true)).toBe(false);
    expect(matchesStatusFilters(filters({ unlock: ['unlocked'], cookableOnly: true }), perfect, false, false)).toBe(false);
  });
});

describe('not cooked', () => {
  const soup = recipe('菌菇汤');
  const tier = (proficiency: 0 | 1 | 2 | 3 | 4 | null) =>
    getRecipeStatus(
      soup,
      record({ recipes: { [soup.id]: { state: 'unlocked', proficiency, source: 'manual', updated_at: null } } }),
    );

  it('joins To master and dishes still black and white in the collection', () => {
    expect(uncookedReason(tier(0), true, true)).toBe('pending');
    expect(uncookedReason(tier(0), false, true)).toBe('both');
    expect(uncookedReason(tier(2), false, true)).toBe('album');
    expect(uncookedReason(tier(2), true, true)).toBeNull();
    // unlocked without a tier says nothing about cooking
    expect(uncookedReason(tier(null), true, true)).toBeNull();
  });

  it('leaves the collection out when this device has no collection data', () => {
    expect(uncookedReason(tier(2), false, false)).toBeNull();
    expect(uncookedReason(tier(0), false, false)).toBe('pending');
    const unknown = getRecipeStatus(recipe('竹香苹果冰'), record());
    expect(uncookedReason(unknown, false, false)).toBeNull();
  });

  it('judges locked and N/A dishes by the collection alone', () => {
    const locked = getRecipeStatus(recipe('乡蔬小麦面'), record({ cooking_level: 1 }));
    expect(uncookedReason(locked, false, true)).toBe('album');
    expect(uncookedReason(locked, false, false)).toBeNull();
    const feast = getRecipeStatus(recipe('奇迹盛宴丰年饭'), null);
    expect(uncookedReason(feast, false, true)).toBe('album');
    expect(uncookedReason(feast, true, true)).toBeNull();
    expect(uncookedReason(feast, false, false)).toBeNull();
  });

  it('filters on the same rule', () => {
    const f: StatusFilters = { ...EMPTY_STATUS_FILTERS, uncookedOnly: true };
    expect(matchesStatusFilters(f, tier(0), null, true, false)).toBe(true);
    expect(matchesStatusFilters(f, tier(3), null, false, true)).toBe(true);
    expect(matchesStatusFilters(f, tier(3), null, false, false)).toBe(false);
    expect(matchesStatusFilters(f, tier(3), null, true, true)).toBe(false);
    expect(matchesStatusFilters({ ...f, proficiency: [3] }, tier(3), null, false, true)).toBe(true);
    expect(matchesStatusFilters(EMPTY_STATUS_FILTERS, tier(3), null, true, true)).toBe(true);
  });
});

describe('optimistic patch', () => {
  it('sets, clears and drops proficiency outside the unlocked state', () => {
    const view: CuisineRecordView = { selected_key: 'default', active_key: null, accounts: [], record: record() };
    const next = applyPatch(view, {
      cooking_level: 5,
      recipes: { a: { state: 'locked', proficiency: 3 }, b: { state: 'unlocked', proficiency: 2 } },
    });
    expect(next.record.cooking_level).toBe(5);
    expect(next.record.recipes.a.proficiency).toBeNull();
    expect(next.record.recipes.b.proficiency).toBe(2);
    expect(view.record.recipes).toEqual({});
    expect(applyPatch(next, { recipes: { a: null } }).record.recipes.a).toBeUndefined();
  });
});
