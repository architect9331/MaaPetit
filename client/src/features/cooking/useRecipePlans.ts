import { useMemo } from 'react';
import type { CuisineRecipe } from '@/utils/cuisineRecipes';
import { useAutoCookPlanStore, useExplorePlanStore } from '@/stores/cookingAutoCookPlanStore';
import { AUTO_COOK_MAX_DISHES } from '@/utils/cookingAutoCookPlan';

/** 按当前排序和清单剩余容量预览。做菜与探索分别订阅各自的清单。 */
export function useRecipePlans(recipes: readonly CuisineRecipe[]) {
  const autoCookCount = useAutoCookPlanStore(state => state.plan.entries.length);
  const entries = useExplorePlanStore(state => state.plan.entries);
  const addMany = useExplorePlanStore(state => state.addMany);
  const pending = useMemo(() => {
    const room = Math.max(0, AUTO_COOK_MAX_DISHES - entries.length);
    if (!room) return [];
    const queued = new Set(entries.map(entry => entry.recipe));
    return recipes.filter(recipe => !queued.has(recipe.id)).slice(0, room).map(recipe => recipe.id);
  }, [entries, recipes]);
  return {
    autoCookCount, exploreCount: entries.length, pendingCount: pending.length,
    addToExplore: () => {
      if (pending.length) addMany(pending, 'unlock');
    },
  };
}
