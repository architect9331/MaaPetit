import * as React from 'react';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RECIPES } from '@/catalog/recipes';
import type { RecipeStatusInfo } from '@/records/recipeStatus/recipeStatus';
import { makeWorkbenchDom, type WorkbenchElement } from './stubs/workbenchDom';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}(${Object.entries(params).map(([k, v]) => `${k}=${String(v)}`).join(',')})` : key,
    i18n: { language: 'zh-CN', resolvedLanguage: 'zh-CN' },
  }),
}));
const records = vi.hoisted(() => ({ state: { record: null as unknown, load: () => Promise.resolve() } }));
vi.mock('@/records/cooking/cookingRecordStore', () => ({
  useCookingRecordStore: Object.assign((select: (state: typeof records.state) => unknown) => select(records.state), {
    getState: () => records.state,
  }),
}));
const values = vi.hoisted(() => new Map<string, string>());
vi.stubGlobal('localStorage', {
  getItem: (key: string) => values.get(key) ?? null,
  setItem: (key: string, value: string) => values.set(key, value),
  removeItem: (key: string) => values.delete(key),
});

const { AutoCookToggleButton, PlanButton } = await import('@/components/items/PlanButton');
const { CookingAutoCookPanel } = await import('@/features/cooking/CookingAutoCookPanel');
const { useAutoCookPlanStore, useExplorePlanStore } = await import('@/records/cookingPlan/cookingAutoCookPlanStore');
const { AUTO_COOK_MAX_DISHES, setPlanPortions } = await import('@/records/cookingPlan/cookingAutoCookPlan');

const info = (status: RecipeStatusInfo['status'], proficiency: RecipeStatusInfo['proficiency'] = null): RecipeStatusInfo =>
  ({ status, proficiency, basis: 'record', unlockLevel: null });
const soup = RECIPES.find((recipe) => recipe.name === '时鱼汤')!;

let dom: ReturnType<typeof makeWorkbenchDom>;
let root: Root;

beforeEach(async () => {
  dom = makeWorkbenchDom();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('document', dom.document);
  vi.stubGlobal('window', dom.document.defaultView);
  useAutoCookPlanStore.getState().clear();
  useExplorePlanStore.getState().clear();
  const { createRoot } = await import('react-dom/client');
  root = createRoot(dom.document.body.appendChild(dom.document.createElement('div')) as unknown as HTMLElement);
});

afterEach(async () => {
  await React.act(async () => root.unmount());
  vi.unstubAllGlobals();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
});

const render = (status: RecipeStatusInfo) =>
  React.act(async () => root.render(React.createElement(AutoCookToggleButton, { recipe: soup, info: status })));
const click = (element: WorkbenchElement) => React.act(async () => element.click());
const toggle = () => dom.document.body.elements().find((element) => element.getAttribute('data-autocook-toggle') === soup.id)!;
const dialog = () => dom.document.body.elements().find((element) => element.getAttribute('role') === 'dialog');
const dialogButton = (key: string) => dialog()!.elements('button').find((button) => button.textContent === key)!;
const cooking = () => useAutoCookPlanStore.getState().plan.entries.map((entry) => entry.recipe);
const exploring = () => useExplorePlanStore.getState().plan.entries.map((entry) => entry.recipe);

describe('clearing a cooking plan', () => {
  it.for(['cook', 'explore'] as const)('asks before clearing only the current %s list', async (mode, { onTestFinished }) => {
    useAutoCookPlanStore.getState().atLeast([{ recipe: soup.id }]);
    useExplorePlanStore.getState().atLeast([{ recipe: soup.id }]);
    const current = mode === 'cook' ? useAutoCookPlanStore : useExplorePlanStore;
    const previous = current.getState().plan.reserve;
    onTestFinished(() => current.getState().editReserve(() => previous));
    current.getState().editReserve((now) => ({ ...now, all_fish: { keep: { 1: 10 } } }));
    const before = current.getState().plan;
    await React.act(async () => root.render(React.createElement(CookingAutoCookPanel, {
      mode, statusById: new Map([[soup.id, info('locked')]]), inventory: null, noStock: true,
    })));
    const clear = () => dom.document.body.elements('button').find((el) => el.textContent === 'cookingWorkbench.autoCookClear')!;
    await click(clear());
    const message = mode === 'cook' ? 'autoCookClearConfirm' : 'exploreClearConfirm';
    expect(dialog()?.textContent).toContain(message + '(count=1)');
    expect([cooking(), exploring()]).toEqual([[soup.id], [soup.id]]);
    await click(dialogButton('common.cancel'));
    expect(dialog()).toBeUndefined();
    expect([cooking(), exploring()]).toEqual([[soup.id], [soup.id]]);
    await click(clear());
    await click(dialogButton('cookingWorkbench.autoCookClear'));
    expect(dialog()).toBeUndefined();
    expect([cooking(), exploring()]).toEqual(mode === 'cook' ? [[], [soup.id]] : [[soup.id], []]);
    expect(current.getState().plan).toEqual({ ...before, entries: [] });
    expect(clear()).toBeUndefined();
  });
});

describe('the + Auto-Cook button on a recipe card', () => {
  it('adds and removes a learned dish without asking', async () => {
    await render(info('unlocked', 2));
    await click(toggle());
    expect(cooking()).toEqual([soup.id]);
    expect(toggle().getAttribute('aria-pressed')).toBe('true');
    expect(dialog()).toBeUndefined();
    await click(toggle());
    expect(cooking()).toEqual([]);
  });

  it('adds the portions asked for, and is not done before there are as many', async () => {
    const portions = () => useAutoCookPlanStore.getState().plan.entries.map((entry) => entry.portions);
    const pressed = () => toggle().getAttribute('aria-pressed');
    await React.act(async () => root.render(React.createElement(AutoCookToggleButton, { recipe: soup, info: info('unlocked', 2), portions: 2 })));
    expect(toggle().textContent).toBe('cookingWorkbench.tabAutoCook ×2');
    await click(toggle());
    expect([portions(), pressed()]).toEqual([[2], 'true']);
    // On the list with fewer it is filled up, also when the list is full; with more, or as many as there can be, it is done.
    for (const [count, done] of [[1, 'false'], [0, 'false'], [2, 'true'], [5, 'true'], [-1, 'true']] as const) {
      await React.act(async () => useAutoCookPlanStore.getState().editEntries((now) => setPlanPortions(now, soup.id, count)));
      expect([count, pressed()]).toEqual([count, done]);
    }
    await React.act(async () => {
      useAutoCookPlanStore.getState().editEntries((now) => setPlanPortions(now, soup.id, 1));
      useAutoCookPlanStore.getState().atLeast(RECIPES.filter((recipe) => recipe.category === 'simple').map(({ id }) => ({ recipe: id })));
    });
    expect(cooking()).toHaveLength(AUTO_COOK_MAX_DISHES);
    await click(toggle());
    expect(portions()[0]).toBe(2);
    await click(toggle());
    expect(cooking()).not.toContain(soup.id);
  });

  it('asks about a dish not learned: explore it only, or add it to both lists', async () => {
    await render(info('locked'));
    await click(toggle());
    expect(dialog()?.textContent).toContain('cookingWorkbench.exploreFirstBody');
    await click(dialogButton('cookingWorkbench.exploreFirstExplore'));
    expect([cooking(), exploring()]).toEqual([[], [soup.id]]);
    expect(dialog()).toBeUndefined();

    useExplorePlanStore.getState().clear();
    await click(toggle());
    await click(dialogButton('cookingWorkbench.exploreFirstBoth'));
    expect([cooking(), exploring()]).toEqual([[soup.id], [soup.id]]);
  });

  it('offers only Auto-Cook when the dish is already on the explore list, and cancel adds nothing', async () => {
    useExplorePlanStore.getState().atLeast([{ recipe: soup.id }]);
    await render(info('unlocked', 0)); // 待掌握: the game shows its explore button
    await click(toggle());
    expect(dialog()?.textContent).toContain('cookingWorkbench.exploreFirstInList');
    expect(dialog()!.elements('button').map((button) => button.textContent)).toEqual([
      'common.cancel',
      'cookingWorkbench.exploreFirstCook',
    ]);
    await click(dialogButton('common.cancel'));
    expect(cooking()).toEqual([]);
    await click(toggle());
    await click(dialogButton('cookingWorkbench.exploreFirstCook'));
    expect([cooking(), exploring()]).toEqual([[soup.id], [soup.id]]);
  });
});

describe('a full Auto-Cook list', () => {
  it('still lets a dish not learned go to Auto-Explore alone', async () => {
    const others = RECIPES.filter((recipe) => recipe.id !== soup.id && recipe.category === 'simple');
    useAutoCookPlanStore.getState().atLeast(others.slice(0, AUTO_COOK_MAX_DISHES).map(({ id }) => ({ recipe: id })));
    expect(cooking()).toHaveLength(AUTO_COOK_MAX_DISHES);
    await render(info('unlocked', 2));
    expect(toggle().getAttribute('disabled')).not.toBeNull(); // a learned dish has nowhere to go
    await render(info('locked'));
    expect(toggle().getAttribute('disabled')).toBeNull();
    await click(toggle());
    await click(dialogButton('cookingWorkbench.exploreFirstExplore'));
    expect(exploring()).toEqual([soup.id]);
  });
});

describe('the plan button shared by cards, details and the neighbor recipe peek', () => {
  const show = (recipe: (typeof RECIPES)[number], status?: RecipeStatusInfo) =>
    React.act(async () => root.render(React.createElement(PlanButton, { recipe, info: status })));
  const marks = () => dom.document.body.elements()
    .flatMap((element) => ['data-autocook-toggle'].filter((name) => element.getAttribute(name) !== null));

  it('offers Auto-Cook for every dish it cooks, assorted ones too, and nothing for the others', async () => {
    await show(soup, info('unlocked', 2));
    expect(marks()).toEqual(['data-autocook-toggle']);
    const miracle = RECIPES.find((recipe) => recipe.category === 'miracle')!;
    await show(miracle, info('na'));
    expect(marks()).toEqual([]);
  });

  it('asks first about an assorted dish the handbook has not collected, and only then', async () => {
    const assorted = RECIPES.find((recipe) => recipe.category === 'free')!;
    const button = () => dom.document.body.elements().find((element) => element.getAttribute('data-autocook-toggle') === assorted.id)!;
    // Without the handbook collection (万象收藏 never synced) it is not known: it goes in, the screen decides.
    await show(assorted, info('na'));
    await click(button());
    expect([cooking(), dialog()]).toEqual([[assorted.id], undefined]);
    useAutoCookPlanStore.getState().clear();
    records.state.record = { collected_recipes: { items: [] } };
    await show(assorted, info('na'));
    await click(button());
    expect(dialog()?.textContent).toContain('cookingWorkbench.exploreFirstBody');
    await click(dialogButton('cookingWorkbench.exploreFirstBoth'));
    expect([cooking(), exploring()]).toEqual([[assorted.id], [assorted.id]]);
    useAutoCookPlanStore.getState().clear();
    records.state.record = { collected_recipes: { items: [assorted.id] } };
    await show(assorted, info('na'));
    await click(button());
    expect([cooking(), dialog()]).toEqual([[assorted.id], undefined]);
    records.state.record = null;
  });

  it('reads the cooking record once when no status is given (the neighbor handbook has none)', async () => {
    const load = vi.fn(() => Promise.resolve());
    records.state.load = load;
    await show(soup);
    expect(load).toHaveBeenCalledTimes(1);
    expect(marks()).toEqual(['data-autocook-toggle']);
  });
});
