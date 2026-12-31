/** 料理图鉴按友邻喜好筛选 */
import { RECIPES, type Recipe } from './recipes';
import { giftReactions } from './giftReactions';
import { neighbors } from './handbookNeighbors';
import { countGifts, matchesGiftFilter, type GiftCount, type NeighborGiftFilter } from './neighborGifts';

export function matchesNeighborGift(filter: NeighborGiftFilter, recipe: Recipe): boolean {
  return matchesGiftFilter(filter, (neighborId) => giftReactions(recipe, neighborId));
}

let counts: ReadonlyMap<string, GiftCount> | null = null;

/** 每位友邻、每种反应各有几道菜；资料不随界面变，第一次用到时算 */
export function cookingGiftCounts(): ReadonlyMap<string, GiftCount> {
  counts ??= countGifts(RECIPES, neighbors.map(({ id }) => id), giftReactions);
  return counts;
}
