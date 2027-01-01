import { describe, expect, it } from 'vitest';
import type { CookingRecord, ProficiencyLevel } from '@/records/cooking/cookingRecord';
import type { Inventory } from '@/records/inventory/inventory';
import { inventoryOf, partlyKnown } from './stubs/inventory';
import { autoCookServings, fallsShort, planServings, worthPlanning, type AutoCookSettings } from '@/records/cookingPlan/autoCookServings';
import { DEFAULT_AUTO_COOK_PLAN, slotCandidates, UNLIMITED } from '@/records/cookingPlan/cookingAutoCookPlan';
import { hasIngredientsFor } from '@/records/recipeStatus/recipeStatus';
import { cookingItems, recipeByName } from '@/catalog/handbookCooking';

// 地三鲜 takes a potato, an eggplant and a pepper; an eggplant has at least purple quality.
const dish = recipeByName.get('地三鲜')!;
const [potato, eggplant, pepper] = slotCandidates(dish).map((slot) => slot.find((id) => cookingItems[id].quality === 2)!);
const [, otherPotato] = slotCandidates(dish)[0].filter((id) => id !== potato);

const three = inventoryOf({ [potato]: [3], [eggplant]: [3], [pepper]: [3] });
const learned = (proficiency: ProficiencyLevel = 4): CookingRecord => ({
  cooking_level: null,
  recipes: { [dish.id]: { state: 'unlocked', proficiency, source: 'scan', updated_at: null } },
});
const settings = (plan: Partial<AutoCookSettings['plan']> = {}): AutoCookSettings => ({ plan: { ...DEFAULT_AUTO_COOK_PLAN, ...plan }, groups: new Map() });
const purple = { maxQuality: 'purple' } as const;

describe('whether Auto-Cook would make a dish now', () => {
  it('is not the question whether the ingredients are there', () => {
    expect(hasIngredientsFor(dish, three)).toBe(true);
    expect(autoCookServings(dish, learned(), three, settings())).toEqual({ learned: true, servings: 0 });
    expect(autoCookServings(dish, learned(), three, settings(purple))).toEqual({ learned: true, servings: 3 });
  });

  it('leaves alone what is kept back, and takes the ingredient chosen for a slot', () => {
    const kept = settings({ ...purple, reserve: { [potato]: { keep: { 0: 2 } } } });
    expect(autoCookServings(dish, learned(), three, kept).servings).toBe(1);
    const chosen = settings({ ...purple, entries: [{ recipe: dish.id, portions: 5, materials: [otherPotato, null, null] }] });
    expect(autoCookServings(dish, learned(), three, chosen).servings).toBe(0);
  });

  it('skips a dish that was never cooked, whatever is there', () => {
    expect(autoCookServings(dish, learned(0), three, settings(purple))).toEqual({ learned: false, servings: 3 });
  });

  it('cannot tell as long as something that would do was not read', () => {
    const partly = partlyKnown({ [eggplant]: [3], [pepper]: [3] });
    expect(autoCookServings(dish, learned(), partly, settings(purple)).servings).toBeNull();
    expect(autoCookServings(dish, learned(), null, settings(purple)).servings).toBeNull();
    expect(autoCookServings(dish, null, null, settings(purple))).toEqual({ learned: true, servings: null });
  });

  it('is worth planning unless it surely makes too few', () => {
    const worth = (servings: number | null, learnt = true) => worthPlanning({ learned: learnt, servings }, 3);
    expect([worth(3), worth(2), worth(null), worth(0, false)]).toEqual([true, false, true, true]); // who has not learned it is asked first
  });
});

describe('how many servings a dish of the plan is enough for', () => {
  const entry = (portions: number) => ({ recipe: dish.id, portions, materials: [] });
  const of = (portions: number, inventory: Inventory | null) => {
    const servings = planServings(dish, entry(portions), inventory, purple);
    return [servings.known, servings.possible, fallsShort(entry(portions), servings)];
  };

  it('falls short only of what is surely not there', () => {
    expect(of(3, three)).toEqual([3, 3, false]);
    expect(of(4, three)).toEqual([3, 3, true]);
    expect(of(4, null)).toEqual([null, null, false]);
    // Until the ingredients run out: that is something to do as long as it makes one
    expect(of(UNLIMITED, three)).toEqual([3, 3, false]);
    expect(of(UNLIMITED, inventoryOf())).toEqual([0, 0, true]);
  });

  it('may be enough for more when something was not read', () => {
    const [known, possible, short] = of(4, partlyKnown({ [potato]: [3], [eggplant]: [5], [pepper]: [5] }));
    expect([known, Number(possible) > 4, short]).toEqual([3, true, false]);
  });
});
