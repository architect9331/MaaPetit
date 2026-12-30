import { describe, expect, it } from 'vitest';
import { RECIPES } from '@/catalog/recipes';
import { creatureGiftReactions, giftReactions, livingGiftReactions, matchingGifts, opinionOf } from '@/catalog/giftReactions';
import { creatures } from '@/catalog/handbookCreatures';
import { giftTagItems } from '@/catalog/handbookGiftTags';
import { neighbors } from '@/catalog/handbookNeighbors';
import { loadLivingEntries } from '@/catalog/livingLookup';
import { GIFT_REACTIONS, type GiftReaction } from '@/catalog/neighborGifts';

const dish = (name: string) => RECIPES.find((recipe) => recipe.name === name)!;

describe('how a neighbor reacts to a thing', () => {
  it('is the same on the page of the thing as on the page of the neighbor', async () => {
    const living = await loadLivingEntries();
    for (const { id, gifts } of neighbors) for (const reaction of GIFT_REACTIONS) {
      const listed = new Set(gifts[reaction].flatMap((gift) => (gift.kind === 'tag' ? giftTagItems(gift.name, living, id)!.items : [gift.name])));
      const dishes = RECIPES.filter((recipe) => giftReactions(recipe, id).includes(reaction)).map(({ name }) => name);
      const animals = creatures.filter((creature) => creatureGiftReactions(creature, id).includes(reaction)).map(({ names }) => names['zh-CN']);
      const pieces = [...living].filter(([, { catalog, item }]) => livingGiftReactions(catalog, item, id).includes(reaction)).map(([name]) => name);
      expect(dishes, `${id} ${reaction}`).toEqual(RECIPES.map(({ name }) => name).filter((name) => listed.has(name)));
      expect(animals, `${id} ${reaction}`).toEqual(creatures.map(({ names }) => names['zh-CN']).filter((name) => listed.has(name)));
      expect(pieces, `${id} ${reaction}`).toEqual([...living.keys()].filter((name) => listed.has(name)));
    }
  });

  it('is a liking only when nothing speaks against it, and what no list names is not a dislike', async () => {
    expect([[], ['like'], ['love', 'like'], ['dislike'], ['love', 'dislike']].map((all) => opinionOf(all as GiftReaction[])))
      .toEqual(['unknown', 'likes', 'likes', 'dislikes', 'both']);
    // Whoever goes by the love alone gives 绵朵莉 a table that comes back
    const { catalog, item } = (await loadLivingEntries()).get('随想折叠桌')!;
    const reactions = livingGiftReactions(catalog, item, 'medowlyn');
    expect([reactions[0], opinionOf(reactions)]).toEqual([expect.stringMatching(/^(love|like)$/), 'both']);
  });

  it('counts the tags for fruit, tomato and seafood, and the dishes without details', () => {
    // On the lists of the neighbors: 蛮蛮 likes 含水果, 绵朵莉 dislikes 含海鲜, 云果 likes 神秘菜肴.
    expect(giftReactions(dish('馥郁瓜果茶'), 'manna')).toEqual(['like']);
    expect(giftReactions(dish('海鲜粥'), 'medowlyn')).toEqual(['dislike']);
    expect(giftReactions(dish('神秘的茶'), 'yunguo')).toEqual(['like']);
    expect(matchingGifts(dish('卡拉红汁炖肉'), 'harpeno', 'like').map(({ name }) => name)).toEqual(['炖菜']);
  });
});
