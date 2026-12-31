/** 把图鉴、背包、料理记录和友邻记录整理成 `giftPlan` 要的样子：每位友邻喜欢什么，手头有什么 */
import type { CookingRecord } from '@/records/cooking';
import type { BackpackItemIds, ItemId } from '@/catalog/backpackItemIds';
import { craftsFromStock } from '@/records/crafts';
import { craftProfit } from '@/catalog/craftProfit';
import { dishesFromStock } from '@/records/recipeStatus';
import { heldCount, type Inventory } from '@/records/inventory';
import { possibleLikes, type GiftLike, type GiftSupply, type HeldGift, type MadeGift, type Receiver } from './giftPlan';
import { recipeByName } from '@/catalog/handbookCooking';
import { giftItem } from '@/catalog/handbookGiftItems';
import { giftTagItems, isGiftable } from '@/catalog/handbookGiftTags';
import type { neighbors } from '@/catalog/handbookNeighbors';
import type { LivingItem } from '@/catalog/livingCatalog';
import type { LivingEntries } from '@/catalog/livingLookup';
import { getMaterialById, getMaterialSellPrice } from '@/catalog/materialPrices';
import type { GiftReaction } from '@/catalog/neighborGifts';
import { foundState, giftKey, type FoundGifts } from '@/records/neighbors';
import { givenId } from '@/catalog/neighborVersion';
import { recipeValue } from '@/catalog/recipeValue';

type Neighbor = (typeof neighbors)[number];
type Gift = Neighbor['gifts']['love'][number];

const NONE: ReadonlySet<string> = new Set();

/** 符合一条喜好的物品；家具与服饰仅包含可以赠送给这位友邻的 */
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
  const entries = (reaction: GiftReaction) => neighbor.gifts[reaction].map((gift) => {
    const state = found ? foundState(found, reaction, gift) : 'found';
    return { key: giftKey(gift), name: gift.name, found: state === 'found', unsure: state === 'unknown', ...itemsOf(gift, neighbor.id, living) };
  });
  return {
    id: neighbor.id,
    likes: (['love', 'like'] as const).flatMap((reaction) => entries(reaction).map((entry) => ({ reaction, ...entry }))),
    dislikes: entries('dislike'),
    skipped,
  };
}

const priceOf = (id: string): number => {
  const material = getMaterialById(Number(id));
  return material ? getMaterialSellPrice(material) : Infinity;
};

const worth = (materials: ReadonlyMap<string, number>): number | null => {
  let sum = 0;
  for (const [id, count] of materials) {
    const material = getMaterialById(Number(id));
    if (!material) return null;
    sum += getMaterialSellPrice(material) * count;
  }
  return sum;
};

export interface GiftStock {
  /** 手头有什么；还没读到时是 null */
  inventory: Inventory | null;
  living: LivingEntries;
  ids: BackpackItemIds;
  record: CookingRecord | null;
  /** 今天还能在别人店里买几件 */
  purchases: number;
  /** 家具能送到一件不剩 */
  giveLast: boolean;
  /** 图鉴里标了已收集的家具，编号 */
  collected: ReadonlySet<string>;
}

export function giftSupply({ living, ids: plainIds, inventory, record, purchases, giveLast, collected }: GiftStock): GiftSupply {
  const ids = new Map([...plainIds].map(([name, id]) => [name, givenId(id, living.get(name))]));
  const bag = new Map<string, HeldGift>();
  for (const [name, id] of ids) {
    const entry = living.get(name);
    const held = heldCount(inventory, id);
    if (!held.known) continue;
    if (entry?.catalog.id === 'clothing') {
      bag.set(name, { id, ...held, value: entry.item.neighborPrice ?? null, outfit: true });
      continue;
    }
    const piece = entry?.catalog.id === 'furniture' ? entry.item : undefined;
    bag.set(name, { id, ...held, value: sellPrice(name, id, piece), ...(piece && !giveLast ? { keepLast: true } : {}) });
  }
  // 每格用手头最便宜的食材
  const made = new Map<string, MadeGift>([...dishesFromStock(record, inventory, (a, b) => priceOf(a) - priceOf(b))]
    .map(([{ name }, materials]) => [name, { source: 'cook', materials, value: worth(materials) }]));
  const furniture = [...living.values()].filter(({ catalog }) => catalog.id === 'furniture').map(({ item }) => item);
  for (const [item, materials] of craftsFromStock(furniture, inventory)) {
    made.set(item.name, { source: 'craft', materials, value: craftProfit(item)?.materials ?? worth(materials),
      ...(collected.has(String(item.id)) ? {} : { untried: true }) });
  }
  const shop = new Map(furniture.flatMap(({ name, glenn }) => (glenn === undefined ? [] : [[name, glenn] as const])));
  const materials = new Map([...made.values()].flatMap((gift) => [...gift.materials.keys()]).map((id) => [id, heldCount(inventory, id).known]));
  return { ids, bag, made, materials, shop, purchases };
}

/** 送出去的那件的中文名；名单里没有的是 undefined */
export const givenName = ({ ids }: GiftSupply, gift: ItemId | null): string | undefined => [...ids].find(([, id]) => id === gift)?.[0];

/** 一件能卖多少碎钱；查不到的（种子、肥料）是 null。料理按完美熟练度估 */
function sellPrice(name: string, id: string, furniture?: LivingItem): number | null {
  if (furniture) return furniture.sell ?? null;
  const recipe = recipeByName.get(name);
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
 * 每条挑一件：先看送出去会不会算成别的（`possibleLikes`），一定会的不列；再是已经有普通款的，最后是花得最少的
 */
export function outfitsToPrepare({ likes, dislikes }: Receiver, { bag }: GiftSupply, living: LivingEntries, owned: ReadonlySet<string>): OutfitToPrepare[] {
  return likes.flatMap((like) => {
    const { name, found, unsure, items, inferred } = like;
    if (found || unsure || inferred.size || [...items].some((item) => living.get(item)?.catalog.id !== 'clothing')) return [];
    const has = (item: LivingItem) => owned.has(String(item.id));
    const outfits = [...items].flatMap((outfit) => {
      const possible = possibleLikes(likes, outfit);
      if (!possible.includes(like) || dislikes.some((dislike) => dislike.items.has(outfit))) return [];
      const { item } = living.get(outfit)!;
      return [{ item, held: bag.has(outfit), doubtful: possible.length > 1, owned: has(item), cost: moneyNeeded(item, has(item)) }];
    });
    if (outfits.some(({ held, doubtful }) => held && !doubtful)) return [];
    const [best] = outfits.filter(({ held }) => !held).sort((a, b) => Number(a.doubtful) - Number(b.doubtful) || Number(b.owned) - Number(a.owned)
      || (a.cost < b.cost ? -1 : a.cost > b.cost ? 1 : a.item.id - b.item.id));
    return best ? [{ gift: name, item: best.item, owned: best.owned }] : [];
  });
}
