import { useEffect, useMemo } from 'react';
import { useIngredientGroupStore } from './ingredientGroupStore';
import { groupMembers, type GroupMembers } from './ingredientGroups';

/** 全部食材组的成员（预设的和自定义的）；自定义的没读过就先读一次。还没读到、读不出来时是 null：清单里写着的组不知道是哪几种 */
export function useIngredientGroups(): GroupMembers | null {
  const groups = useIngredientGroupStore((state) => state.record?.groups ?? null);
  useEffect(() => {
    if (!useIngredientGroupStore.getState().record) void useIngredientGroupStore.getState().load();
  }, []);
  return useMemo(() => groups && groupMembers(groups), [groups]);
}
