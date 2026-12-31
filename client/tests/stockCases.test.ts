/** How much of an ingredient auto-cook may use: the cases the agent and the client both have to get right (tests/fixtures/stock_cases.json) */
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { INGREDIENT_KINDS } from '@/catalog/ingredientKinds';
import { getMaterialByName } from '@/catalog/materialPrices';
import type { AutoCookQuality } from '@/records/cookingPlan/cookingPlanSettings';
import type { ReserveValue } from '@/records/cookingPlan/cookingPlanReserve';
import { pickLevels } from '@/records/cookingPlan/cookingPlanStock';
import { inventoryOf } from './stubs/inventory';

/** A row for a whole kind of ingredients stands under the kind's own name */
interface Case { says: string; material: string; have: number[]; quality: AutoCookQuality; reserve?: ReserveValue; [kind: string]: unknown; usable: Record<string, number> }
const CASES = JSON.parse(readFileSync('../tests/fixtures/stock_cases.json', 'utf8')) as Case[];

it.each(CASES)('$says', ({ material, have, quality, reserve, usable, ...rest }) => {
  const id = String(getMaterialByName(material)!.id);
  const inventory = inventoryOf({ [id]: have });
  const kinds = Object.entries(rest).filter(([kind]) => INGREDIENT_KINDS.includes(kind)) as [string, ReserveValue][];
  const levels = pickLevels(inventory, { id }, {
    maxQuality: quality, reserve: { ...(reserve !== undefined && { [id]: reserve }), ...Object.fromEntries(kinds) },
  });
  expect(Object.fromEntries(levels.filter(([, count]) => count > 0))).toEqual(usable);
});
