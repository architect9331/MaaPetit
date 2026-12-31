import { expect, it } from 'vitest';
import { RECIPES } from '@/catalog/recipes';
import { cookingItems } from '@/catalog/handbookCooking';
import { DEFAULT_AUTO_COOK_PLAN } from '@/records/cookingPlan/cookingAutoCookPlan';
import { estimateServings } from '@/records/cookingPlan/cookingPlanStock';
import { starSlots } from '@/records/inventory/inventory';
import { hasIngredientsFor } from '@/records/recipeStatus/recipeStatus';
import type { CookingRecord } from '@/records/cooking/cookingRecord';
import { dishesFromStock } from '@/records/recipeStatus/dishesFromStock';
import { inventoryOf } from './stubs/inventory';

const everything = inventoryOf(Object.fromEntries(Object.keys(cookingItems).map((id) => [id, Array<number>(starSlots(id)).fill(10)])));

it('lists a dish whose ingredients are there, also when auto-cook would not use them', () => {
  // 地三鲜 takes ingredients above the quality auto-cook uses unless told otherwise.
  const dish = RECIPES.find(({ name }) => name === '地三鲜')!;
  const record: CookingRecord = {
    cooking_level: null,
    recipes: { [dish.id]: { state: 'unlocked', proficiency: 1, source: 'scan', updated_at: null } },
  };
  expect([...dishesFromStock(record, everything).keys()]).toEqual([dish]);
  expect([dishesFromStock(record, null).size, dishesFromStock(null, everything).size]).toEqual([0, 0]);
  expect(hasIngredientsFor(dish, everything)).toBe(true);
  expect(estimateServings(dish, everything, DEFAULT_AUTO_COOK_PLAN)).toBe(0);
  expect(estimateServings(dish, everything, { ...DEFAULT_AUTO_COOK_PLAN, maxQuality: 'gold' })).toBeGreaterThan(0);
});
