import { cuisineByName } from '@/utils/handbookCooking';
import type { LivingEntries } from '@/utils/livingLookup';

// 料理优先；物品目录还没加载或礼物只是材料时不生成链接。
export function giftTarget(name: string, living: LivingEntries) {
  const recipe = cuisineByName.get(name);
  if (recipe) return { type: 'recipe', id: recipe.id } as const;
  return living.has(name) ? { type: 'living', name } as const : undefined;
}
