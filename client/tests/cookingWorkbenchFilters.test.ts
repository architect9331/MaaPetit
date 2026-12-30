import { useAutoCookPlanStore, useExplorePlanStore } from '@/stores/cookingAutoCookPlanStore';
import { AUTO_COOK_MAX_DISHES } from '@/utils/cookingAutoCookPlan';
import * as React from 'react';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '@/i18n';
import type { CuisineInventory, CuisineRecordView } from '@/services/cuisineRecordService';
import { makeWorkbenchDom, WorkbenchElement } from './stubs/workbenchDom';

const backend = vi.hoisted(() => ({ views: new Map<string, unknown>(), active: 'CN:100001' }));

vi.mock('@/services/hostClient', () => ({ watchJournal: () => () => {} }));
vi.mock('@/services/cuisineRecordService', () => ({
  fetchCuisineRecord: async (key: string | null) => backend.views.get(key ?? backend.active),
  updateCuisineRecord: async (key: string | null) => backend.views.get(key ?? backend.active),
}));
vi.mock('@/components/handbook/HandbookItemIcon', () => ({ HandbookItemIcon: () => null }));

import { CookingWorkbenchModal } from '@/components/CookingWorkbenchModal';
import { useCuisineRecordStore } from '@/stores/cuisineRecordStore';
import { CUISINE_RECIPES } from '@/utils/cuisineRecipes';
import { cookingDetails } from '@/utils/handbookCooking';

/** 一道菜每个槽位的第一种候选各有 9 份，这道菜库存可做 */
function stockFor(recipeName: string): CuisineInventory {
  const items: Record<string, number[]> = {};
  for (const slot of cookingDetails[recipeName]!.slotItems!) items[slot[0]] = [9];
  return { items, source: 'manual', updated_at: null };
}

const cookable = CUISINE_RECIPES.find((recipe) => cookingDetails[recipe.name]?.slotItems?.length)!;
const view = (key: string, inventory: CuisineInventory | null): CuisineRecordView => ({
  selected_key: key,
  active_key: 'CN:100001',
  accounts: [
    { key: 'CN:100001', uid: '100001', is_active: true },
    { key: 'CN:100002', uid: '100002', is_active: false },
  ],
  record: { schema_version: 1, cooking_level: null, recipes: {}, inventory, updated_at: null },
});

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
  backend.views.set('CN:100001', view('CN:100001', stockFor(cookable.name)));
  backend.views.set('CN:100002', view('CN:100002', null));
  useCuisineRecordStore.setState({ view: null, chosenKey: null, error: null, loading: false });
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
    expect(cards().length).toBeLessThan(CUISINE_RECIPES.length);

    await React.act(async () => useCuisineRecordStore.getState().selectAccount('CN:100002'));
    expect(toggle()).toBeUndefined();
    expect(cards()).toHaveLength(CUISINE_RECIPES.length);

    await React.act(async () => useCuisineRecordStore.getState().selectAccount('CN:100001'));
    expect(toggle()!.getAttribute('aria-pressed')).toBe('false');
  });
});

// The test renders the real catalog and plan buttons through two changes to the exploration list.
it('only offers the recipes that still fit and leaves the cooking plan alone', { timeout: 30_000 }, async () => {
  const account = view('CN:100001', null);
  account.record.cooking_level = 1;
  backend.views.set('CN:100001', account);
  const cooking = useAutoCookPlanStore.getState().plan;
  const explore = useExplorePlanStore.getState();
  const previous = explore.plan;
  explore.clear();
  try {
    await React.act(async () => root!.render(React.createElement(CookingWorkbenchModal, { open: true, onClose: () => {} })));
    await React.act(async () => filtersButton()!.click());
    const buttons = () => dom.document.body.elements('button');
    await React.act(async () => buttons().find(el => el.getAttribute('data-cooking-toggle') === 'explore')!.click());
    const ids = cards().map(el => el.getAttribute('data-cooking-card')!);
    expect(ids.length).toBeGreaterThan(AUTO_COOK_MAX_DISHES);
    await React.act(async () => explore.addMany(ids.slice(0, AUTO_COOK_MAX_DISHES - 1), 'unlock'));
    const add = () => dom.document.body.elements().find(el => el.getAttribute('data-explore-add-all') != null)!.elements('button')[0];
    expect(add().textContent).toContain('（1 道）');
    await React.act(async () => add().click());
    expect(add().getAttribute('disabled')).not.toBeNull();
    expect(add().textContent).toContain('（0 道）');
    expect(useExplorePlanStore.getState().plan.entries.map(e => e.recipe)).toEqual(ids.slice(0, AUTO_COOK_MAX_DISHES));
    expect(useAutoCookPlanStore.getState().plan).toBe(cooking);
  } finally {
    await React.act(async () => useExplorePlanStore.setState({ plan: previous }));
  }
});
