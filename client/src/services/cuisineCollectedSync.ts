import { collectedIngredients } from '@/utils/albumProgress';
import { updateCuisineRecord } from './cuisineRecordService';

/**
 * 把万象收藏里已收集的食材写进料理记录。`accountKey` 是要写的账号，「同步万象收藏」传菜品收集
 * 写进的那个账号，两样写在一起；null 表示游戏当前账号。
 * 料理库存扫描用它缩小识别候选：没收集到的食材不会出现在背包里。失败不影响调用方。
 */
export async function syncCollectedIngredients(accountKey: string | null = null): Promise<boolean> {
  try {
    const { items, categories } = collectedIngredients();
    if (!categories.length) return false;
    await updateCuisineRecord(accountKey, { collected: { items, categories, source: 'album' } });
    return true;
  } catch {
    return false;
  }
}
