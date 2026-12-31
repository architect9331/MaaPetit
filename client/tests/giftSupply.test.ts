import { beforeAll, describe, expect, it } from 'vitest';
import { loadBackpackItemIds, type BackpackItemIds } from '@/catalog/backpackItemIds';
import { recipeByName } from '@/catalog/handbookCooking';
import { giftTagItems } from '@/catalog/handbookGiftTags';
import { neighbors } from '@/catalog/handbookNeighbors';
import { loadLivingEntries, type LivingEntries } from '@/catalog/livingLookup';
import { getMaterialByName, getMaterialSellPrice } from '@/catalog/materialPrices';
import { planGifts, type Receiver } from '@/records/giftPlan/giftPlan';
import { giftSupply, givenName } from '@/records/giftPlan/giftSupply';
import { giftKey } from '@/records/neighbors/neighborProgress';
import type { CookingRecord } from '@/records/cooking/cookingRecord';
import type { Inventory } from '@/records/inventory/inventory';
import { afterScans, inventoryOf, partlyKnown } from './stubs/inventory';

const idOf = (name: string) => String(getMaterialByName(name)!.id);
const priceOf = (name: string) => getMaterialSellPrice(getMaterialByName(name)!);
const [CARP, KOI, ORE, LILY] = ['草鱼', '三色锦鲤', '陨星矿石', '白百合'].map(idOf);

let living: LivingEntries;
let ids: BackpackItemIds;
beforeAll(async () => { [living, ids] = await Promise.all([loadLivingEntries(), loadBackpackItemIds()]); });

const stock = inventoryOf;
const learned = (...names: string[]): CookingRecord['recipes'] =>
  Object.fromEntries(names.map((name) => [recipeByName.get(name)!.id, { state: 'unlocked', proficiency: 1, source: 'scan', updated_at: null }]));

function supply(inventory: Inventory | null, recipes: CookingRecord['recipes']) {
  const record: CookingRecord = { cooking_level: null, recipes };
  return giftSupply({ living, ids, inventory, record, purchases: 0, giveLast: true, collected: new Set() });
}
const made = (...stocked: Parameters<typeof supply>) => supply(...stocked).made;

describe('what can be made as a gift', () => {
  it('is a learned dish, with the cheapest of the ingredients there are', () => {
    expect(priceOf('草鱼')).toBeLessThan(priceOf('三色锦鲤'));
    const soup = made(stock({ [KOI]: [2, 0, 0], [CARP]: [1, 0, 0] }), learned('时鱼汤')).get('时鱼汤');
    expect(soup).toEqual({ source: 'cook', materials: new Map([[CARP, 1], [KOI, 1]]), value: priceOf('草鱼') + priceOf('三色锦鲤') });
    expect(made(stock({ [CARP]: [9, 0, 0] }), learned('时鱼汤')).get('时鱼汤')!.materials).toEqual(new Map([[CARP, 2]]));
  });

  it('is no dish that is not learned, or whose ingredients may be missing', () => {
    expect(made(stock({ [CARP]: [9, 0, 0] }), {}).has('时鱼汤')).toBe(false);
    expect(made(stock({ [CARP]: [1, 0, 0] }), learned('时鱼汤')).has('时鱼汤')).toBe(false);
    expect(made(partlyKnown({ [CARP]: [1, 0, 0] }), learned('时鱼汤')).has('时鱼汤')).toBe(false);
    expect(made(null, learned('时鱼汤')).size).toBe(0);
  });

  it('is furniture with enough of every material', () => {
    const chair = living.get('灿烂月亮椅')!.item;
    expect(chair.craft).toEqual({ [ORE]: 10 });
    const planting = (count: number | null) => made(afterScans({ planting: { [ORE]: count } }), {});
    expect(planting(10).get(chair.name)).toMatchObject({ source: 'craft', materials: new Map([[ORE, 10]]), untried: true });
    for (const count of [9, null]) expect(planting(count).has(chair.name)).toBe(false);
  });

  it('counts what was read of a material, though another cell of it was not', () => {
    // 白百合 is an ingredient and a material of furniture; those two were counted in two ways, and the dish lost.
    const flowers = stock({ [LILY]: [{ count: 20, unread: true }] });
    const found = supply(flowers, learned('和煦花果茶'));
    expect(found.materials.get(LILY)).toBe(20);
    const tea = { reaction: 'like', key: '2010024', name: '和煦花果茶', found: true, items: new Set(['和煦花果茶']), inferred: new Set<string>() } as const;
    const friend: Receiver = { id: 'friend', likes: [tea], dislikes: [], skipped: new Set() };
    expect(planGifts([friend], found, 'cost').gifts.get('friend')).toMatchObject({ name: '和煦花果茶', source: 'cook' });
    // The same goes for furniture: enough was read for this one.
    const vase = [...found.made].find(([, { source, materials }]) => source === 'craft' && materials.has(LILY));
    expect(vase).toBeDefined();
    // And for giving the flower itself, though nobody knows how many there are altogether.
    const two = ['a', 'b'].map((id): Receiver => ({ ...friend, id, likes: [{ ...tea, name: '白百合', items: new Set(['白百合']) }] }));
    expect([...planGifts(two, found, 'cost').gifts.values()].map(({ name, source }) => [name, source])).toEqual([['白百合', 'bag'], ['白百合', 'bag']]);
    expect(found.bag.get('白百合')).toMatchObject({ known: 20, possible: Infinity });
  });
});

describe('what a gift is known by in the records', () => {
  it('is the id of the thing, the same in the lists of the neighbors and in the backpack, and the name of a tag', () => {
    const { ids: known } = supply(null, {});
    for (const gift of neighbors.flatMap(({ gifts }) => Object.values(gifts).flat())) {
      expect(giftKey(gift), gift.name).toBe(gift.kind === 'tag' ? `#${gift.name}` : known.get(gift.name));
    }
  });

  it('is there for everything that some neighbor likes, and tells its name again', () => {
    const plan = supply(null, {});
    const tags = neighbors.flatMap(({ id, gifts }) => [...gifts.love, ...gifts.like].filter(({ kind }) => kind === 'tag').map(({ name }) => giftTagItems(name, living, id)));
    const names = new Set(tags.flatMap((list) => [...list?.items ?? [], ...list?.inferred ?? []]));
    expect(names.size).toBeGreaterThan(1000);
    expect([...names].filter((name) => givenName(plan, plan.ids.get(name) ?? null) !== name)).toEqual([]);
  });
});
