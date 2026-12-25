/** 把图鉴、背包、料理记录和友邻记录整理成 `giftPlan` 要的样子：每位友邻喜欢什么，手头有什么 */
import type { CuisineInventory, CuisineRecord } from '@/services/cuisineRecordService';
import type { FoundGifts } from '@/services/neighborRecordService';
import type { BagItemIds } from './bagItemIds';
import { findInBag, heldInBag, type BagShelves } from './bagLiving';
import { plannable } from './cookingAutoCookPlan';
import { craftProfit } from './craftProfit';
import { knownTotal } from './cuisineInventory';
import { ownedRecipeIds } from './cuisineOwnedRecipes';
import { canCookFromInventory, getRecipeStatus } from './cuisineRecipeStatus';
import { CUISINE_RECIPES, type CuisineRecipe } from './cuisineRecipes';
import { countedAs, type GiftLike, type GiftSupply, type HeldGift, type MadeGift, type Receiver } from './giftPlan';
import { cookingDetails, cuisineByName } from './handbookCooking';
import { giftItem } from './handbookGiftItems';
import { giftTagItems, isGiftable } from './handbookGiftTags';
import type { neighbors } from './handbookNeighbors';
import type { LivingItem } from './livingCatalog';
import type { LivingEntries } from './livingLookup';
import { getMaterialById, getMaterialSellPrice } from './materialPrices';
import type { GiftReaction } from './neighborGifts';
import { giftKey, isFound } from './neighborRecord';
import { neighborVersionId } from './neighborVersion';
import { recipeValue } from './recipeValue';

type Neighbor = (typeof neighbors)[number];
type Gift = Neighbor['gifts']['love'][number];

const NONE: ReadonlySet<string> = new Set();

/** 一条喜好对得上哪些东西；服饰只有这位友邻穿得上的友邻版 */
function itemsOf(gift: Gift, neighborId: string, living: LivingEntries): Pick<GiftLike, 'items' | 'inferred'> {
  if (gift.kind !== 'tag') {
    const entry = living.get(gift.name);
    return { items: entry && !isGiftable(entry, neighborId) ? NONE : new Set([gift.name]), inferred: NONE };
  }
  const list = giftTagItems(gift.name, living, neighborId);
  return { items: new Set(list?.items), inferred: new Set(list?.inferred) };
}

/** 一位友邻，按资料页的顺序。没有喜好记录的不知道哪些是新的，都当作已解锁，不说成能发现；有记录但这一条没记过的是不一定 */
export function giftReceiver(neighbor: Neighbor, found: FoundGifts | undefined, living: LivingEntries, skipped: ReadonlySet<string> = NONE): Receiver {
  const entries = (reaction: GiftReaction) => neighbor.gifts[reaction].map((gift) => ({
    name: giftKey(gift.name),
    found: !found || isFound(found, reaction, gift.name),
    unsure: found !== undefined && found[reaction]?.[giftKey(gift.name)] === undefined,
    ...itemsOf(gift, neighbor.id, living),
  }));
  return {
    id: neighbor.id,
    likes: (['love', 'like'] as const).flatMap((reaction) => entries(reaction).map((entry) => ({ reaction, ...entry }))),
    dislikes: entries('dislike'),
    skipped,
  };
}

/** 每格用手头最便宜的食材；凑不出来时是 null。`canCookFromInventory` 说够的，偶尔也会因为先用了便宜的而凑不出 */
function cheapestIngredients(recipe: CuisineRecipe, inventory: CuisineInventory): Map<string, number> | null {
  const used = new Map<string, number>();
  const price = (id: string) => {
    const material = getMaterialById(Number(id));
    return material ? getMaterialSellPrice(material) : Infinity;
  };
  const slots = (cookingDetails[recipe.name]?.slotItems ?? [])
    .map((slot) => [...new Set(slot)].filter((id) => knownTotal(inventory, id) > 0))
    .sort((a, b) => a.length - b.length);
  for (const slot of slots) {
    const id = slot.filter((item) => knownTotal(inventory, item) > (used.get(item) ?? 0)).sort((a, b) => price(a) - price(b))[0];
    if (id === undefined) return null;
    used.set(id, (used.get(id) ?? 0) + 1);
  }
  return used;
}

const worth = (materials: ReadonlyMap<string, number>): number | null => {
  let sum = 0;
  for (const [id, count] of materials) {
    const material = getMaterialById(Number(id));
    if (!material) return null;
    sum += getMaterialSellPrice(material) * count;
  }
  return sum;
};

/** 学会了、食材也够的菜。没有料理记录或库存时不知道，不列 */
function cookable(record: CuisineRecord | null): Map<string, MadeGift> {
  const made = new Map<string, MadeGift>();
  const inventory = record?.inventory;
  if (!record || !inventory) return made;
  const owned = ownedRecipeIds(record);
  for (const recipe of CUISINE_RECIPES) {
    if (!plannable(recipe) || getRecipeStatus(recipe, record, owned.has(recipe.id)).status !== 'unlocked') continue;
    if (canCookFromInventory(recipe, inventory) !== true) continue;
    const materials = cheapestIngredients(recipe, inventory);
    if (materials) made.set(recipe.name, { source: 'cook', materials, value: worth(materials) });
  }
  return made;
}

export interface GiftStock {
  living: LivingEntries;
  ids: BagItemIds;
  shelves: BagShelves;
  record: CuisineRecord | null;
  /** 今天还能在别人店里买几件 */
  purchases: number;
  /** 只剩一件的家具也能送 */
  giveLast: boolean;
  /** 图鉴里标了已收集的家具，编号 */
  collected: ReadonlySet<string>;
}

export function giftSupply({ living, ids, shelves, record, purchases, giveLast, collected }: GiftStock): GiftSupply {
  const bag = new Map<string, HeldGift>();
  for (const [name, plain] of ids) {
    const entry = living.get(name);
    const id = entry?.catalog.id === 'clothing' ? neighborVersionId(plain) : plain;
    const held = findInBag(shelves, id);
    // 沿用的旧数不算有；没看清件数的至少有一件
    if (!held || held.old) continue;
    const count = held.count ?? 1;
    if (entry?.catalog.id === 'clothing') {
      bag.set(name, { id, count, value: entry.item.neighborPrice ?? null, outfit: true });
      continue;
    }
    bag.set(name, { id, count, value: sellPrice(name, id, entry?.catalog.id === 'furniture' ? entry.item : undefined),
      ...(entry?.catalog.id === 'furniture' && count === 1 && !giveLast ? { last: true } : {}) });
  }
  const made = cookable(record);
  const shop = new Map<string, number>();
  const materials = new Map<string, number>();
  const hold = (id: string) => {
    if (!materials.has(id)) materials.set(id, heldInBag(shelves, id) ?? 0);
    return materials.get(id)!;
  };
  for (const [name, { catalog, item }] of living) {
    if (catalog.id !== 'furniture') continue;
    if (item.glenn !== undefined) shop.set(name, item.glenn);
    const needs = Object.entries(item.craft ?? {});
    if (needs.length && needs.every(([id, count]) => hold(id) >= count)) {
      made.set(name, { source: 'craft', materials: new Map(needs), value: craftProfit(item)?.materials ?? worth(new Map(needs)),
        ...(collected.has(String(item.id)) ? {} : { untried: true }) });
    }
  }
  for (const { source, materials: used } of made.values()) if (source === 'cook') for (const id of used.keys()) if (!materials.has(id)) materials.set(id, knownTotal(record?.inventory ?? null, id));
  return { bag, made, materials, shop, purchases };
}

/** 一件能卖多少碎钱；查不到的（种子、肥料）是 null。料理按完美熟练度估 */
function sellPrice(name: string, id: string, furniture?: LivingItem): number | null {
  if (furniture) return furniture.sell ?? null;
  const recipe = cuisineByName.get(name);
  if (recipe) return recipeValue(recipe)?.sale ?? null;
  const material = getMaterialById(Number(id));
  return material ? getMaterialSellPrice(material) : giftItem(name)?.price ?? null;
}

export interface OutfitToPrepare {
  /** 哪一条喜好 */
  gift: string;
  item: LivingItem;
  /** 已经有普通款，等友邻衣橱刷出友邻版 */
  owned: boolean;
}

/** 还要花多少碎钱（友邻服饰币和碎钱 1:1）：友邻版的，没有普通款时加上普通款的；不知道的当作很贵 */
const moneyNeeded = ({ glenn = Infinity, neighborPrice = Infinity }: LivingItem, owned: boolean): number => neighborPrice + (owned ? 0 : glenn);

/**
 * 确定还没解锁、只有服饰能解锁的喜好（拖鞋、连衣裙、点名的几件），背包里又没有友邻版：先要有普通款，友邻衣橱才会刷出友邻版。
 * 每条挑一件：先看送出去会不会算成别的（`countedAs`），一定会的不列；再是已经有普通款的，最后是花得最少的
 */
export function outfitsToPrepare({ likes, dislikes }: Receiver, { bag }: GiftSupply, living: LivingEntries, owned: ReadonlySet<string>): OutfitToPrepare[] {
  return likes.flatMap((like) => {
    const { name, found, unsure, items, inferred } = like;
    if (found || unsure || inferred.size || [...items].some((item) => living.get(item)?.catalog.id !== 'clothing')) return [];
    const has = (item: LivingItem) => owned.has(String(item.id));
    const outfits = [...items].flatMap((outfit) => {
      const counted = countedAs(likes, outfit)!;
      if (counted.match !== like || dislikes.some((dislike) => dislike.items.has(outfit))) return [];
      const { item } = living.get(outfit)!;
      return [{ item, held: bag.has(outfit), doubtful: counted.doubtful, owned: has(item), cost: moneyNeeded(item, has(item)) }];
    });
    if (outfits.some(({ held, doubtful }) => held && !doubtful)) return [];
    const [best] = outfits.filter(({ held }) => !held).sort((a, b) => Number(a.doubtful) - Number(b.doubtful) || Number(b.owned) - Number(a.owned)
      || (a.cost < b.cost ? -1 : a.cost > b.cost ? 1 : a.item.id - b.item.id));
    return best ? [{ gift: name, item: best.item, owned: best.owned }] : [];
  });
}
