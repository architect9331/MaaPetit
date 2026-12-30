/** 按账号的料理记录怎么读和改。页面先变，再写盘；没写进去就退回原来的，原因在 `unsaved` 里 */
import { createAccountRecordStore, lastRead, type AccountRecord } from '@/records/account';
import { savedText, saveText } from '@/records/device';
import { knownIds } from '@/records/marks';
import { oldList } from '@/records/marks/store';
import { loggers } from '@/utils/logger';
import type { CookingChanges, CookingRecord } from './cookingRecord';
import { LEGACY_OWNED_STORAGE_KEY, OWNED_MIGRATED_STORAGE_KEY, collectedRecipeIds, recipeHandbook } from './collectedRecipes';

/** 把修改先套到显示着的记录上，界面立即响应 */
export function withChanges(record: CookingRecord, changes: CookingChanges): CookingRecord {
  const next = { ...record, recipes: { ...record.recipes } };
  if ('cooking_level' in changes) next.cooking_level = changes.cooking_level ?? null;
  for (const [id, change] of Object.entries(changes.recipes ?? {})) {
    if (change === null) delete next.recipes[id];
    else next.recipes[id] = {
      state: change.state,
      proficiency: change.state === 'unlocked' ? change.proficiency ?? null : null,
      source: 'manual',
      updated_at: null,
    };
  }
  if (changes.collected_recipes) {
    const items = new Set(record.collected_recipes?.items ?? []);
    for (const [id, collected] of Object.entries(changes.collected_recipes)) {
      if (collected) items.add(id);
      else items.delete(id);
    }
    next.collected_recipes = { ...record.collected_recipes, items: [...items], updated_at: null };
  }
  return next;
}

export const useCookingRecordStore = createAccountRecordStore<CookingRecord, CookingChanges>(
  'cooking', 'line', withChanges, (record) => void moveOldMarks(record),
);

/** 要不要迁移本机旧勾选：记录里还没有图鉴收集，且没迁移过，或上次只迁进了 default 而现在是游戏账号 */
function shouldMove({ accountKey, collected_recipes: collected }: AccountRecord<CookingRecord>): boolean {
  if (collected != null) return false;
  const movedTo = savedText(OWNED_MIGRATED_STORAGE_KEY);
  return movedTo === null || (movedTo === 'default' && accountKey !== 'default');
}

/** 迁移过的账号，成没成都算：没写成的，下次打开客户端再试 */
const moved = new Set<string>();

/** 本机旧版本的图鉴勾选迁进读到的这个账号的记录，只迁一次 */
async function moveOldMarks(record: AccountRecord<CookingRecord>): Promise<void> {
  const { accountKey } = record;
  if (moved.has(accountKey) || !shouldMove(record)) return;
  const old = [...knownIds(recipeHandbook, oldList(LEGACY_OWNED_STORAGE_KEY) ?? [])];
  if (!old.length) return;
  moved.add(accountKey);
  try {
    await useCookingRecordStore.getState().save(accountKey, { collected_recipes: Object.fromEntries(old.map((id) => [id, true])) });
  } catch (error) {
    loggers.app.warn('迁移本机图鉴收集失败:', error);
    return;
  }
  try {
    saveText(OWNED_MIGRATED_STORAGE_KEY, accountKey);
  } catch {
    // 记不下标记也没关系：这个账号的记录里已经有图鉴收集，不会再迁移
  }
}

/** 在页面上这个账号的记录里标上或去掉这些菜的收集标记。已经是这样的不写，所以再叫一次什么也不写；没写进去就退回，原因在 `unsaved` 里 */
export async function markDishes(ids: Iterable<string>, collected: boolean): Promise<void> {
  const state = useCookingRecordStore.getState();
  const record = lastRead(state);
  const marked = collectedRecipeIds(record);
  const changes = Object.fromEntries([...ids].filter((id) => marked.has(id) !== collected).map((id) => [id, collected]));
  if (record && Object.keys(changes).length) await state.change({ collected_recipes: changes });
}
