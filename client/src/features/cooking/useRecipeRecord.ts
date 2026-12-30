import { useEffect, useMemo } from 'react';
import { CUISINE_RECIPES, isZeroRareRecipe, type DishCategoryId } from '@/utils/cuisineRecipes';
import { explorable } from '@/utils/cookingAutoCookPlan';
import { useCuisineRecordStore } from '@/stores/cuisineRecordStore';
import { hasCuisineAlbumData, ownedRecipeIds } from '@/utils/cuisineOwnedRecipes';
import {
  PROFICIENCY_LEVELS,
  canCookFromInventory,
  getRecipeStatus,
  isCookableNow,
  proficiencyKey,
  type ProficiencyFilter,
  type UnlockStatus,
  uncookedReason,
} from '@/utils/cuisineRecipeStatus';

export function useRecipeRecord(open: boolean) {
  // 按账号的料理记录：烹饪等级、每道菜的状态、库存和图鉴收集（切换账号时跟着换）
  const cuisineRecord = useCuisineRecordStore((state) => state.view?.record ?? null);
  const setRecipesCollected = useCuisineRecordStore((state) => state.setRecipesCollected);
  const owned = useMemo(() => ownedRecipeIds(cuisineRecord), [cuisineRecord]);
  useEffect(() => {
    if (open) void useCuisineRecordStore.getState().load();
  }, [open]);
  const statusById = useMemo(
    () =>
      new Map(
        CUISINE_RECIPES.map((recipe) => [recipe.id, getRecipeStatus(recipe, cuisineRecord, owned.has(recipe.id))]),
      ),
    [cuisineRecord, owned],
  );
  // 「待确认」的菜不算未解锁：工具还不知道，图标照常亮着
  const isLocked = (recipeId: string) => statusById.get(recipeId)?.status === 'locked';
  // 只随库存重算：改状态、勾图鉴时不用把每道菜的槽位组合再试一遍
  const inventory = cuisineRecord?.inventory ?? null;
  const cookableById = useMemo(
    () => new Map(CUISINE_RECIPES.map((recipe) => [recipe.id, canCookFromInventory(recipe, inventory)])),
    [inventory],
  );
  const albumKnown = useMemo(() => hasCuisineAlbumData(cuisineRecord, owned), [cuisineRecord, owned]);
  const uncookedById = useMemo(
    () =>
      new Map(
        CUISINE_RECIPES.map((recipe) => [
          recipe.id,
          uncookedReason(statusById.get(recipe.id)!, owned.has(recipe.id), albumKnown),
        ]),
      ),
    [statusById, owned, albumKnown],
  );

  // 图鉴收集的勾选按单道菜写进当前账号的记录
  const markOwned = (ids: string[], collected: boolean) => {
    void setRecipesCollected(
      Object.fromEntries(ids.filter((id) => owned.has(id) !== collected).map((id) => [id, collected])),
    );
  };

  const toggleOwned = (id: string) => markOwned([id], !owned.has(id));

  const setCategoryOwnedAll = (catId: DishCategoryId, selectAll: boolean) => {
    markOwned(CUISINE_RECIPES.filter((r) => r.category === catId).map((r) => r.id), selectAll);
  };

  const markZeroRareOwned = () => {
    markOwned(CUISINE_RECIPES.filter(isZeroRareRecipe).map((r) => r.id), true);
  };

  // 筛选芯片上的数量按全部菜谱统计，不随其他筛选变化
  const statusChipOptions = useMemo(() => {
    const infos = [...statusById.values()];
    const unlock = (['locked', 'unlocked', 'unknown'] as UnlockStatus[]).map((id) => ({
      id,
      count: infos.filter((info) => info.status === id).length,
    }));
    const proficiency = ([...PROFICIENCY_LEVELS, 'none'] as ProficiencyFilter[]).map((id) => ({
      id,
      count: infos.filter((info) => proficiencyKey(info) === id).length,
    }));
    const cookable = CUISINE_RECIPES.filter((r) =>
      isCookableNow(statusById.get(r.id)!, cookableById.get(r.id) ?? null),
    ).length;
    const uncollected = CUISINE_RECIPES.length - CUISINE_RECIPES.filter((r) => owned.has(r.id)).length;
    const uncooked = [...uncookedById.values()].filter((reason) => reason !== null).length;
    const explore = CUISINE_RECIPES.filter((r) =>
      explorable(statusById.get(r.id), r, albumKnown ? owned.has(r.id) : null),
    ).length;
    return { unlock, proficiency, cookable, uncollected, uncooked, explore };
  }, [statusById, cookableById, owned, uncookedById, albumKnown]);

  return {
    cuisineRecord, inventory, owned, albumKnown, isLocked, statusById, cookableById, uncookedById,
    statusChipOptions, markOwned, toggleOwned, setCategoryOwnedAll, markZeroRareOwned,
  };
}
