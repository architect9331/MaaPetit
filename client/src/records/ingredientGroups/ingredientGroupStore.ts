import { createAccountRecordStore, lastRead } from '@/records/account';
import type { IngredientGroup, IngredientGroupChange } from './ingredientGroupRecord';

interface IngredientGroups {
  /** 自定义的，按新建的先后。还没读到（`record` 是 null）时不知道有哪些，不能当成一个也没有 */
  groups: readonly IngredientGroup[];
}

/** 按组改：新的加在最后，已有的原地替换，null 是删除；别处同时改的其他组不受影响 */
export const useIngredientGroupStore = createAccountRecordStore<IngredientGroups, Readonly<Record<string, IngredientGroupChange>>>('ingredient_groups', 'line');

/** 几个账号共用一份，记在谁名下都是它；还没读到时没有谁，就用没有账号的那个名字 */
const NOBODY = 'default';

/** 新建、替换或删除一个组；没存下时抛错，原来的还在 */
export async function saveIngredientGroup(id: string, change: IngredientGroupChange): Promise<void> {
  const state = useIngredientGroupStore.getState();
  await state.save(lastRead(state)?.accountKey ?? NOBODY, { [id]: change });
}
