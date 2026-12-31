import { requirements } from '@/catalog/flowerGarden';
import { flowerKey, getFamilyRecipes } from '@/catalog/flowerHybrid';
import {
  buildBreedRecommendations, getNextUnlockableRecipes, nextNewFlowers, parentNeeds, unlockStages,
} from '@/records/flowerBreeding/flowerBreeding';
import { availableFlowers, availableStock } from '@/records/flowerInventory/flowerInventory';
import { describe, expect, it } from 'vitest';

describe('buildBreedRecommendations', () => {
  it('空库存没有任何推荐', () => {
    expect(buildBreedRecommendations({})).toEqual([]);
  });

  it('只填一个父本时不推荐', () => {
    const list = buildBreedRecommendations({ [flowerKey('daisy', 'white')]: 3 });
    expect(list).toEqual([]);
  });

  it('两个父本都有货时给出对应组合', () => {
    const list = buildBreedRecommendations({
      [flowerKey('daisy', 'white')]: 1,
      [flowerKey('daisy', 'yellow')]: 1,
    });
    const hit = list.find((item) => item.id === 'daisy:white+yellow->pastel_pink');
    expect(hit).toBeDefined();
    expect(hit?.result).toBe('pastel_pink');
    expect(hit?.selfCross).toBe(false);
  });

  it('自交需要两朵，只有一朵时不推荐', () => {
    const key = flowerKey('daisy', 'teal');
    expect(buildBreedRecommendations({ [key]: 1 })).toEqual([]);
    const list = buildBreedRecommendations({ [key]: 2 });
    const hit = list.find((item) => item.id === 'daisy:teal+teal->lime');
    expect(hit).toBeDefined();
    expect(hit?.selfCross).toBe(true);
  });

  it('推荐列表按家庭:父本+母本->子代去重', () => {
    const list = buildBreedRecommendations({
      [flowerKey('moon_rose', 'mauve')]: 4,
      [flowerKey('moon_rose', 'pink')]: 1,
      [flowerKey('moon_rose', 'blue')]: 1,
    });
    const ids = list.map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('what a recipe still lacks', () => {
  it('distinguishes unknown, zero, reserved and shared parents', () => {
    const recipe = getFamilyRecipes('daisy').find(r => r.result === 'lime')!;
    const key = 'daisy:teal';
    expect(parentNeeds(recipe, {})[0].missing).toBeNull();
    for (const n of [0,1,2]) expect(parentNeeds(recipe, { [key]: n })[0].missing).toBe(2-n);
    const stock = availableStock({ [key]: 3 }, { [key]: { planted: 7, reserve: 2, picked: 1, reminder: 5, zero: false } });
    expect(stock[key]).toBe(1);
    expect(requirements([{ family: 'daisy', color: 'teal' }, null, { family: 'daisy', color: 'teal' }], [false,false,true])).toEqual(stock);
    expect(unlockStages([recipe], stock)).toEqual([]);
    expect(unlockStages([recipe], { [key]: 2 })).toEqual([[recipe]]);
  });
  it('grows a single owned intermediate parent before a downstream self-cross', () => {
    const makeLime = { id: 'make-lime', family: 'daisy' as const, parentA: 'teal' as const, parentB: 'white' as const, result: 'lime' as const };
    const selfCross = { id: 'lime-self', family: 'daisy' as const, parentA: 'lime' as const, parentB: 'lime' as const, result: 'pink' as const };
    expect(unlockStages([makeLime, selfCross], { 'daisy:teal': 1, 'daisy:white': 1, 'daisy:lime': 1 }))
      .toEqual([[makeLime], [selfCross]]);
  });
});

describe('the next new colors', () => {
  it('counts the same result once even when both routes are known', () => {
    const known = new Set(['bellflower:rose_pink']);
    const next = () => getNextUnlockableRecipes(known).filter(r => r.result === 'starlace');
    expect(next()[0].parentB).toBe('rose_pink');
    known.add('bellflower:sky_blue');
    expect(next()).toHaveLength(1);
    expect(next()[0].parentB).toBe('sky_blue');
  });

  it('are bred from what was collected, what is at hand, and what the shop sells', () => {
    const next = (collected: string[], inventory: Record<string, number>) => nextNewFlowers(new Set(collected), inventory, availableFlowers({ inventory, ledger: {} }))!;
    const colors = (collected: string[], inventory = {}) => next(collected, inventory).filter(({ family }) => family === 'moon_rose').map(({ result }) => result);
    expect(colors([])).toEqual(['mauve', 'cream']); // out of the seeds for sale: pink, blue and teal
    expect(colors(['moon_rose:mauve'])).toEqual(['cream', 'black_velvet']);
    expect(colors([], { 'moon_rose:mauve': 1 })).toEqual(['cream', 'black_velvet']);
    // Of two recipes for a color the one is named that there is enough for
    const starlace = (inventory: Record<string, number>) => next(['bellflower:rose_pink', 'bellflower:sky_blue'], inventory).find(({ result }) => result === 'starlace')!.parentB;
    expect(starlace({ 'bellflower:rose_pink': 1, 'bellflower:sky_blue': 1 })).toBe('sky_blue');
    expect(starlace({ 'bellflower:rose_pink': 2 })).toBe('rose_pink');
  });

  it('are not known as long as nobody knows what was collected', () => {
    expect(nextNewFlowers(null, {}, availableFlowers({ inventory: {}, ledger: {} }))).toBeNull();
  });
});
