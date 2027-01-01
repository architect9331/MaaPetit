import * as React from 'react';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '@/i18n';
import type { CookingRecord } from '@/records/cooking/cookingRecord';
import type { Inventory } from '@/records/inventory/inventory';
import { accountsOf, forget, toldRecord } from './stubs/accountRecord';
import { inventoryOf, partlyKnown } from './stubs/inventory';
import { makeWorkbenchDom, WorkbenchElement } from './stubs/workbenchDom';

const host = vi.hoisted(() => ({ records: new Map<string, unknown>() }));
vi.mock('@/utils/hostClient', async () => (await import('./stubs/accountRecord')).withRecords({
  read: (record, account) => host.records.get(`${record} ${account ?? 'CN:100001'}`),
}));
vi.mock('@/components/items/HandbookItemIcon', () => ({ HandbookItemIcon: () => null }));

import { CookingWorkbenchModal } from '@/features/cooking/CookingWorkbenchModal';
import { showAccount } from '@/records/account/shownAccount';
import { useCookingRecordStore } from '@/records/cooking/cookingRecordStore';
import { AUTO_COOK_MAX_DISHES } from '@/records/cookingPlan/cookingAutoCookPlan';
import { useAutoCookPlanStore, useExplorePlanStore } from '@/records/cookingPlan/cookingAutoCookPlanStore';
import { useBackpack } from '@/records/inventory/backpackStore';
import { RECIPES } from '@/catalog/recipes';
import { cookingDetails } from '@/catalog/handbookCooking';

/** 一道菜每个槽位的第一种候选各有 9 份，这道菜库存可做 */
function stockFor(recipeName: string): Inventory {
  return inventoryOf(Object.fromEntries(cookingDetails[recipeName]!.slotItems!.map((slot) => [slot[0], [9]])));
}

const cookable = RECIPES.find((recipe) => cookingDetails[recipe.name]?.slotItems?.length)!;
/** Nobody has looked at the ingredients of this account yet */
const nothingKnown = partlyKnown({}, { updated_at: null });
function has(key: string, inventory: Inventory, more: Partial<CookingRecord> = {}): void {
  const accounts = accountsOf(['CN:100001', 'CN:100002'], 'CN:100001');
  host.records.set(`cooking ${key}`, toldRecord(key, { cooking_level: null, recipes: {}, ...more } satisfies CookingRecord, { accounts }));
  host.records.set(`backpack ${key}`, toldRecord(key, { inventory }, { accounts }));
}

let dom: ReturnType<typeof makeWorkbenchDom>;
let root: Root | null = null;

beforeEach(async () => {
  setLanguage('zh-CN');
  dom = makeWorkbenchDom();
  vi.stubGlobal('React', React);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('document', dom.document);
  vi.stubGlobal('window', dom.document.defaultView);
  vi.stubGlobal('HTMLElement', WorkbenchElement);
  vi.stubGlobal('requestAnimationFrame', dom.scheduleFrame);
  vi.stubGlobal('cancelAnimationFrame', dom.cancelFrame);
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  has('CN:100001', stockFor(cookable.name));
  has('CN:100002', nothingKnown);
  forget(useCookingRecordStore);
  forget(useBackpack);
  const { createRoot } = await import('react-dom/client');
  root = createRoot(dom.document.body.appendChild(dom.document.createElement('div')) as unknown as HTMLElement);
});

afterEach(async () => {
  if (root) await React.act(async () => root!.unmount());
  root = null;
  vi.unstubAllGlobals();
  setLanguage('en-US');
});

const filtersButton = () =>
  dom.document.body.elements('button').find((button) => button.getAttribute('data-cooking-filters-toggle') != null);
const toggle = () =>
  dom.document.body.elements('button').find((button) => button.getAttribute('data-cooking-toggle') === 'cookable');
const cards = () => dom.document.body.elements().filter((element) => element.getAttribute('data-cooking-card'));

describe('the In stock filter across accounts', () => {
  // Switching accounts re-renders the entire recipe catalog twice under parallel CI load.
  it('turns itself off when the account shown has no inventory, so the list does not go blank', { timeout: 15000 }, async () => {
    await React.act(async () => root!.render(React.createElement(CookingWorkbenchModal, { open: true, onClose: () => {} })));
    // 「库存可做」在「筛选」面板里
    await React.act(async () => filtersButton()!.click());
    await React.act(async () => toggle()!.click());
    expect(toggle()!.getAttribute('aria-pressed')).toBe('true');
    expect(cards().map((card) => card.getAttribute('data-cooking-card'))).toContain(cookable.id);
    expect(cards().length).toBeLessThan(RECIPES.length);

    await React.act(async () => showAccount('CN:100002'));
    expect(toggle()).toBeUndefined();
    expect(cards()).toHaveLength(RECIPES.length);

    await React.act(async () => showAccount('CN:100001'));
    expect(toggle()!.getAttribute('aria-pressed')).toBe('false');
  });
});

describe('the filters of the recipe list', () => {
  const click = (element: WorkbenchElement) => React.act(async () => element.click());
  const button = (label: string) =>
    dom.document.body.elements('button').find((element) => element.textContent.trim().startsWith(label))!;
  const chip = (name: string) =>
    dom.document.body.elements('button').find((element) => element.getAttribute('data-cooking-toggle') === name)!;

  beforeEach(async () => {
    const [locked, pending, done] = RECIPES.filter((recipe) => recipe.category === 'simple');
    const entry = { source: 'manual' as const, updated_at: null };
    has('CN:100001', stockFor(cookable.name), {
      recipes: {
        [locked.id]: { state: 'locked', proficiency: null, ...entry },
        [pending.id]: { state: 'unlocked', proficiency: 0, ...entry },
        [done.id]: { state: 'unlocked', proficiency: 3, ...entry },
      },
      collected_recipes: { items: [done.id], updated_at: null },
    });
    await React.act(async () => root!.render(React.createElement(CookingWorkbenchModal, { open: true, onClose: () => {} })));
    await click(filtersButton()!);
  });

  it('say on each status chip how many dishes it leaves', { timeout: 15000 }, async () => {
    for (const name of ['cookable', 'uncollected', 'uncooked', 'explore']) {
      const count = Number(chip(name).textContent.match(/\d+$/)![0]);
      await click(chip(name));
      expect(count, name).toBeGreaterThan(0);
      expect(cards(), name).toHaveLength(count);
      await click(chip(name));
    }
  });

  it('are counted on the closed panel, outlive another tab and clear all at once', { timeout: 15000 }, async () => {
    await click(chip('uncollected'));
    await click(button('金色'));
    await click(filtersButton()!);
    const gold = RECIPES.filter((recipe) => recipe.quality === 'gold').length;
    expect(filtersButton()!.textContent).toMatch(/2$/);
    expect(cards()).toHaveLength(gold);
    await click(button('库存'));
    expect(cards()).toHaveLength(0);
    await click(button('料理图鉴'));
    expect(cards()).toHaveLength(gold);
    await click(button('重置'));
    expect(cards()).toHaveLength(RECIPES.length);
    expect(filtersButton()!.textContent).not.toMatch(/\d/);
  });
});

// Renders the real catalog and its plan buttons through two changes to the exploration list.
it('only offers the recipes that still fit and leaves the cooking plan alone', { timeout: 30_000 }, async () => {
  has('CN:100001', nothingKnown, { cooking_level: 1 });
  const cooking = useAutoCookPlanStore.getState().plan;
  const explore = useExplorePlanStore.getState();
  const previous = explore.plan;
  explore.clear();
  try {
    await React.act(async () => root!.render(React.createElement(CookingWorkbenchModal, { open: true, onClose: () => {} })));
    await React.act(async () => filtersButton()!.click());
    const buttons = () => dom.document.body.elements('button');
    await React.act(async () => buttons().find((button) => button.getAttribute('data-cooking-toggle') === 'explore')!.click());
    const ids = cards().map((card) => card.getAttribute('data-cooking-card')!);
    expect(ids.length).toBeGreaterThan(AUTO_COOK_MAX_DISHES);
    const add = () => dom.document.body.elements().find((element) => element.getAttribute('data-explore-add-all') != null)!.elements('button')[0];
    expect(add().textContent).toContain(`（${AUTO_COOK_MAX_DISHES} 道）`);
    await React.act(async () => explore.atLeast(ids.slice(0, AUTO_COOK_MAX_DISHES - 1).map((recipe) => ({ recipe }))));
    expect(add().textContent).toContain('（1 道）');
    await React.act(async () => add().click());
    expect(add().getAttribute('disabled')).not.toBeNull();
    expect(add().textContent).toContain('（0 道）');
    expect(useExplorePlanStore.getState().plan.entries.map(({ recipe }) => recipe)).toEqual(ids.slice(0, AUTO_COOK_MAX_DISHES));
    expect(useAutoCookPlanStore.getState().plan).toBe(cooking);
  } finally {
    await React.act(async () => useExplorePlanStore.setState({ plan: previous }));
  }
});

it('offers no recipes to explore as long as the cooking record was not read', { timeout: 15000 }, async () => {
  host.records.delete('cooking CN:100001');
  await React.act(async () => root!.render(React.createElement(CookingWorkbenchModal, { open: true, onClose: () => {} })));
  await React.act(async () => filtersButton()!.click());
  await React.act(async () => dom.document.body.elements('button').find((button) => button.getAttribute('data-cooking-toggle') === 'explore')!.click());
  expect(cards()).toHaveLength(RECIPES.length);
  expect(dom.document.body.elements().some((element) => element.getAttribute('data-explore-add-all') != null)).toBe(false);
});
