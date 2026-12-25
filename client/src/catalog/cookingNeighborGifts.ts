/**
 * 料理图鉴按友邻喜好筛选。每道菜在每位友邻那里的送礼反应取自料理资料的 giftReactions：
 * 按标签（如「荤菜」）或直接点名（友邻「最喜爱」里写的菜）。
 */
import { cookingDetails } from './handbookCooking';
import type { CuisineRecipe } from './cuisineRecipes';
import { GIFT_REACTIONS, matchesGiftFilter, type GiftReaction, type NeighborGiftFilter } from './neighborGifts';

const RESPONSES: Readonly<Record<string, GiftReaction>> = { 喜爱: 'love', 好感: 'like', 反感: 'dislike' };

/** 这位友邻对这道菜的反应（一道菜可以同时按标签和点名命中，去重后按最喜爱、喜欢、不喜欢排） */
export function giftReactions(recipe: CuisineRecipe, neighborId: string): GiftReaction[] {
  const found = new Set<GiftReaction>();
  for (const { neighborId: id, rules } of cookingDetails[recipe.name]?.giftReactions ?? []) {
    if (id !== neighborId) continue;
    for (const rule of rules) {
      const reaction = RESPONSES[rule.response];
      if (reaction) found.add(reaction);
    }
  }
  return GIFT_REACTIONS.filter((reaction) => found.has(reaction));
}

export function matchesNeighborGift(filter: NeighborGiftFilter, recipe: CuisineRecipe): boolean {
  return matchesGiftFilter(filter, (neighborId) => giftReactions(recipe, neighborId));
}
