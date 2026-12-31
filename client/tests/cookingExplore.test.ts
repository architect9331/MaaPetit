import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  AUTO_COOK_PLAN_KEY,
  AUTO_EXPLORE_PLAN_KEY,
  asCookPlan,
  autoCookParams,
  planFromOption,
  sanitizePlan,
  setPlanPortions,
  stillToExplore,
} from '@/records/cookingPlan/cookingAutoCookPlan';
import { explorable, isUnlearned, fitsTray } from '@/records/cookingPlan/autoCookDishes';
import proficiencyCases from '../../tests/fixtures/cooking/proficiency.json';
import { recipeRounds } from '@/records/cookingPlan/cookingPlanStock';
import { RECIPES } from '@/catalog/recipes';
import type { RecipeStatusInfo } from '@/records/recipeStatus/recipeStatus';

const values = new Map<string, string>();

beforeEach(() => {
  values.clear();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
  vi.resetModules();
});

const info = (status: RecipeStatusInfo['status'], proficiency: RecipeStatusInfo['proficiency'] = null): RecipeStatusInfo => ({
  status,
  proficiency,
  basis: 'record',
  unlockLevel: null,
});

describe('learned or not', () => {
  it('counts locked and never-cooked dishes as not learned', () => {
    expect(isUnlearned(info('locked'))).toBe(true);
    expect(isUnlearned(info('unlocked', 0))).toBe(true); // 待掌握: shows 探索菜肴 in the game
    expect(isUnlearned(info('unlocked', 1))).toBe(false);
    expect(isUnlearned(info('unlocked'))).toBe(false);
    expect(isUnlearned(info('unknown'))).toBe(false);
    expect(isUnlearned(undefined)).toBe(false);
  });

  it('takes a four-slot dish too: the agent explores it on its own page', () => {
    const four = RECIPES.find((recipe) => recipe.ingredients.length === 4)!;
    const three = RECIPES.find((recipe) => recipe.ingredients.length === 3)!;
    expect([four, three].every(Boolean)).toBe(true);
    expect([isUnlearned(info('locked'), four), isUnlearned(info('unlocked', 0), four)]).toEqual([true, true]);
    expect([isUnlearned(info('locked'), three), isUnlearned(info('unlocked', 0), three)]).toEqual([true, true]);
    expect([fitsTray(four), fitsTray(three)]).toEqual([true, true]);
  });

  it('cooks every dish of the auto-cook plan, and drops an old explore-only entry instead of cooking it all', () => {
    const plan = asCookPlan(sanitizePlan({
      entries: [
        { recipe: '时鱼汤', portions: 0, target: 'unlock' }, // 0 portions would mean until the ingredients run out
        { recipe: '天然沙拉', portions: 3, target: 'bogus' },
        { recipe: '菌菇汤', portions: 2, target: 'unlock' },
        { recipe: '乡蔬小麦面', portions: 0 },
      ],
    }));
    expect(plan.entries.map(({ recipe, portions, target }) => [recipe, portions, target])).toEqual([
      ['天然沙拉', 3, 'cook'],
      ['菌菇汤', 2, 'cook'],
      ['乡蔬小麦面', 0, 'cook'],
    ]);
    expect(planFromOption(JSON.stringify([{ recipe: '时鱼汤', portions: 0, target: 'unlock' }]))).toEqual([]);
    for (const sent of autoCookParams(plan).plan as Record<string, unknown>[]) {
      expect(sent).not.toHaveProperty('target');
    }
  });

  it('adds dishes to the auto-cook store to cook, five portions each', async () => {
    const { useAutoCookPlanStore } = await import('@/records/cookingPlan/cookingAutoCookPlanStore');
    const store = useAutoCookPlanStore.getState();
    store.atLeast([{ recipe: '时鱼汤' }, { recipe: '天然沙拉', portions: 2 }]);
    expect(useAutoCookPlanStore.getState().plan.entries.map(({ recipe, portions, target }) => [recipe, portions, target])).toEqual([
      ['时鱼汤', 5, 'cook'],
      ['天然沙拉', 2, 'cook'],
    ]);
    expect(JSON.parse(values.get(AUTO_COOK_PLAN_KEY)!).entries[0].target).toBe('cook');
  });
});

describe('auto-explore tab', () => {
  it('keeps every dish as explore only, saved apart from the auto-cook plan', async () => {
    const { useAutoCookPlanStore, useExplorePlanStore } = await import('@/records/cookingPlan/cookingAutoCookPlanStore');
    const four = RECIPES.find((recipe) => recipe.ingredients.length === 4)!;
    // A fresh explore plan allows ingredients up to gold; the auto-cook plan keeps blue.
    expect([useExplorePlanStore.getState().plan.maxQuality, useAutoCookPlanStore.getState().plan.maxQuality]).toEqual(['gold', 'blue']);
    const explore = useExplorePlanStore.getState();
    explore.atLeast([{ recipe: '时鱼汤' }]);
    explore.atLeast(['天然沙拉', '时鱼汤', four.id].map((dish) => ({ recipe: dish })));
    explore.editEntries((now) => setPlanPortions(now, '天然沙拉', 5));
    explore.change({ stopWhenFull: true });
    const plan = useExplorePlanStore.getState().plan;
    expect(plan.entries.map(({ recipe, portions, target }) => [recipe, portions, target])).toEqual([
      ['时鱼汤', 0, 'unlock'],
      ['天然沙拉', 0, 'unlock'],
      [four.id, 0, 'unlock'], // four slots: explored on its own page
    ]);
    expect(plan.stopWhenFull).toBe(false);
    expect(autoCookParams(plan).plan).toMatchObject([
      { recipe: '时鱼汤', portions: 0, target: 'unlock' },
      { recipe: '天然沙拉', portions: 0, target: 'unlock' },
      { recipe: four.id, portions: 0, target: 'unlock' },
    ]);
    expect(JSON.parse(values.get(AUTO_EXPLORE_PLAN_KEY)!).entries).toHaveLength(3);
    expect(values.has(AUTO_COOK_PLAN_KEY)).toBe(false);
    expect(useAutoCookPlanStore.getState().plan.entries).toEqual([]);
  });

  it('drops the dishes the record now has as learned, and keeps those still unknown', () => {
    const assorted = RECIPES.find((recipe) => recipe.category === 'free')!;
    const entries = sanitizePlan({ entries: [] }).entries.concat(
      ['时鱼汤', '天然沙拉', '菌菇汤', assorted.id].map((recipe) => ({ recipe, portions: 0, materials: [], target: 'unlock' as const })),
    );
    const statusById = new Map([['时鱼汤', info('unlocked', 1)], ['天然沙拉', info('unlocked', 0)], ['菌菇汤', info('unknown')]]);
    expect(stillToExplore(entries, statusById).map((entry) => entry.recipe)).toEqual(['天然沙拉', '菌菇汤', assorted.id]);
    expect(stillToExplore(entries, statusById, new Set([assorted.id])).map((entry) => entry.recipe)).toEqual(['天然沙拉', '菌菇汤']);
  });

  it('takes a free cooking dish until the handbook has it', async () => {
    const { useExplorePlanStore } = await import('@/records/cookingPlan/cookingAutoCookPlanStore');
    const assorted = RECIPES.find((recipe) => recipe.category === 'free')!;
    expect([explorable(info('na'), assorted), explorable(info('na'), assorted, true), explorable(info('na'), assorted, null)]).toEqual([true, false, false]);
    useExplorePlanStore.getState().atLeast([{ recipe: assorted.id }]);
    expect(useExplorePlanStore.getState().plan.entries.map(({ recipe, target }) => [recipe, target])).toEqual([
      [assorted.id, 'unlock'],
    ]);
    // The auto-cook tab takes it too: the agent cooks it in free cooking, one portion a cook.
    expect(sanitizePlan({ entries: [{ recipe: assorted.id, portions: 0 }] }).entries.map(({ recipe }) => recipe)).toEqual([assorted.id]);
    const exact = (rounds: number) => ({ rounds, bound: 'exact' });
    expect([recipeRounds(assorted, 7), recipeRounds(assorted, 0), recipeRounds(assorted, -1), recipeRounds(RECIPES.find((r) => r.category === 'simple')!, 7, 2)])
      .toEqual([exact(7), exact(0), null, exact(2)]);
  });

  it.each(proficiencyCases)('estimates $portions portions of $dish before mastery', ({ dish, portions, rounds, bound }) => {
    const recipe = RECIPES.find((r) => r.id === dish)!;
    expect(recipeRounds(recipe, portions, 1)).toEqual({ rounds, bound });
    expect(recipeRounds(recipe, portions, 2)).toEqual({ rounds: Math.ceil(portions / 5), bound: 'exact' });
  });

  it('counts one portion a round until the dish can be cooked in batches', () => {
    const dish = RECIPES.find((recipe) => recipe.category === 'simple')!;
    const rounds = (proficiency: RecipeStatusInfo['proficiency'], ...portions: number[]) =>
      portions.map((count) => recipeRounds(dish, count, proficiency)).map((count) => count && `${count.bound} ${count.rounds}`);
    // 入门: up to 5 portions one by one, then 5 a round. How far it already is, or how many portions
    // will not count, is not known: past 5 the number is only an estimate.
    expect(rounds(1, 0, 1, 2, 5, 6, 10, 12, -1)).toEqual(['exact 0', 'exact 1', 'most 2', 'most 5', 'about 6', 'about 6', 'about 7', null]);
    expect(rounds(0, 5)).toEqual(['most 5']);
    // The same when the record does not say: one round would be too few for a dish that cannot be batched yet.
    expect(rounds(null, 1, 5, 12)).toEqual(['exact 1', 'most 5', 'about 7']);
    for (const proficiency of [2, 4] as const) expect(rounds(proficiency, 5, 12)).toEqual(['exact 1', 'exact 3']);
    expect(recipeRounds(RECIPES.find((recipe) => recipe.category === 'free')!, 12, 1)).toEqual({ rounds: 12, bound: 'exact' });
  });

  it('offers only dishes not learned yet that fit in free cooking', () => {
    const three = RECIPES.find((recipe) => recipe.ingredients.length === 3)!;
    expect([explorable(info('locked'), three), explorable(info('unlocked', 0), three)]).toEqual([true, true]);
    expect([explorable(info('unlocked', 1), three), explorable(info('unknown'), three)]).toEqual([false, false]);
  });
});
