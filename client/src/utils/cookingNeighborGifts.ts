/**
 * 料理图鉴按友邻喜好筛选。每道菜在每位友邻那里的送礼反应取自料理资料的 giftReactions：
 * 按标签（如「荤菜」）或直接点名（友邻「最喜爱」里写的菜）。
 */
import { cookingDetails } from './handbookCooking';
import { CUISINE_RECIPES, type CuisineRecipe } from './cuisineRecipes';
import { neighbors } from './handbookNeighbors';
import { countGifts, GIFT_REACTIONS, matchesGiftFilter, type GiftCount, type GiftReaction, type NeighborGiftFilter } from './neighborGifts';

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

let counts: ReadonlyMap<string, GiftCount> | null = null;

/** 每位友邻、每种反应各有几道菜；资料不随界面变，第一次用到时算 */
export function cookingGiftCounts(): ReadonlyMap<string, GiftCount> {
  counts ??= countGifts(CUISINE_RECIPES, neighbors.map(({ id }) => id), giftReactions);
  return counts;
}
