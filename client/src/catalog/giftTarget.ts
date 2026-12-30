import { recipeByName } from '@/catalog/handbookCooking';
import { giftItem } from '@/catalog/handbookGiftItems';
import type { LivingEntries } from '@/catalog/livingLookup';

// 料理弹食谱，家具和服饰、材料和生物弹各自的小卡；没有资料的不生成链接。
export function giftTarget(name: string, living: LivingEntries) {
  const recipe = recipeByName.get(name);
  if (recipe) return { type: 'recipe', id: recipe.id } as const;
  if (living.has(name)) return { type: 'living', name } as const;
  return giftItem(name) ? { type: 'item', name } as const : undefined;
}
