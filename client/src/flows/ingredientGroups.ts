/** 删掉一个自定义的食材组：组是一份记录，用到它的「自动做菜」「自动探索」两份清单各是一份 */
import { useAutoCookPlanStore, useExplorePlanStore } from '@/records/cookingPlan/store';
import { groupRef } from '@/records/ingredientGroups';
import { saveIngredientGroup } from '@/records/ingredientGroups/store';

/** 组没删成时抛错，两份清单都不动；已经删掉的再删一次，只是再从清单里去掉一遍 */
export async function deleteIngredientGroup(id: string): Promise<void> {
  await saveIngredientGroup(id, null);
  for (const plan of [useAutoCookPlanStore, useExplorePlanStore]) plan.getState().dropGroup(groupRef(id));
}
