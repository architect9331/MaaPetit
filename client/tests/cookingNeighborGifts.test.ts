import { describe, expect, it } from 'vitest';
import { RECIPES } from '@/catalog/recipes';
import { matchesNeighborGift } from '@/catalog/cookingNeighborGifts';
import { giftReactions } from '@/catalog/giftReactions';
import { EMPTY_NEIGHBOR_GIFT_FILTER } from '@/catalog/neighborGifts';

const recipe = (name: string) => RECIPES.find((entry) => entry.name === name)!;

describe('cooking handbook filter by neighbor', () => {
  it('reads reactions by tag and by name, one each, in a fixed order', () => {
    // 哈佩诺: 卡拉红汁炖肉 is a stew (liked by tag) and named among the loved gifts.
    expect(giftReactions(recipe('卡拉红汁炖肉'), 'harpeno')).toEqual(['love', 'like']);
    expect(giftReactions(recipe('轰炸大菇肉'), 'rebella')).toContain('love');
    expect(giftReactions(recipe('果蔬沙拉'), 'msafiri')).toContain('dislike');
  });

  it('keeps every dish without a neighbor, any reaction with no reaction chosen, and the chosen ones otherwise', () => {
    const stew = recipe('卡拉红汁炖肉');
    const salad = recipe('果蔬沙拉');
    expect(matchesNeighborGift(EMPTY_NEIGHBOR_GIFT_FILTER, salad)).toBe(true);
    expect(matchesNeighborGift({ neighbor: 'harpeno', reactions: [] }, stew)).toBe(true);
    expect(matchesNeighborGift({ neighbor: 'harpeno', reactions: ['dislike'] }, stew)).toBe(false);
    expect(matchesNeighborGift({ neighbor: 'harpeno', reactions: ['love'] }, stew)).toBe(true);
    expect(matchesNeighborGift({ neighbor: 'msafiri', reactions: ['love', 'like'] }, salad)).toBe(false);
    const any = RECIPES.filter((entry) => matchesNeighborGift({ neighbor: 'msafiri', reactions: [] }, entry));
    expect(any.length).toBeGreaterThan(0);
    expect(any.every((entry) => giftReactions(entry, 'msafiri').length > 0)).toBe(true);
  });
});
