import { useMemo } from 'react';
import { RECIPES } from '@/catalog/recipes';
import { lastRead } from '@/records/account';
import { wholeRecipeMarks, type CookingRecord } from '@/records/cooking';
import { useCookingRecordStore } from '@/records/cooking/store';
import type { Inventory } from '@/records/inventory';
import { useIngredientStock } from '@/records/inventory/store';
import { hasIngredientsFor, getRecipeStatus, uncookedReason } from './recipeStatus';

/** Every dish as the cooking record has it, and whether the ingredients are there */
function recipeStatuses(record: CookingRecord | null, inventory: Inventory | null) {
  const collected = wholeRecipeMarks(record);
  const owned: ReadonlySet<string> = collected ?? new Set();
  // A new fact about a dish is a line here: the filters, the cards and the detail read it from `of`.
  const facts = new Map(RECIPES.map((recipe) => {
    const info = getRecipeStatus(recipe, record, owned.has(recipe.id));
    return [recipe.id, {
      info,
      /** Whether the stock makes one; null when it does not tell */
      cookable: hasIngredientsFor(recipe, inventory),
      uncooked: uncookedReason(info, owned.has(recipe.id), collected !== null),
    }] as const;
  }));
  return {
    inventory,
    /** The dishes marked as collected in the handbook; null as long as the cooking record was not read */
    owned: record && owned,
    /** The same, or null when the handbook was never synced or ticked: then nobody knows */
    collected,
    statusById: new Map([...facts].map(([id, { info }]) => [id, info])),
    of: (recipeId: string) => facts.get(recipeId)!,
  };
}
export type RecipeStatuses = ReturnType<typeof recipeStatuses>;

/**
 * Those of the account that the pages show, for the workbench: when the cooking record cannot be read any more, they are as they were before, and its account bar says so. What
 * the stock is enough for is only told as long as that is known. The same object until one of the two changes, so it can be a dependency
 */
export function useRecipeStatuses(): RecipeStatuses {
  const record = useCookingRecordStore(lastRead);
  const inventory = useIngredientStock();
  return useMemo(() => recipeStatuses(record, inventory), [record, inventory]);
}
