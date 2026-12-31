/** 愿望单里记什么，和照着它算的：按怎么获得分组，合计材料和价钱 */
import type { LivingCatalog, LivingItem } from '@/catalog/livingCatalog';

export interface Wish {
  /** 想要几件，1～999 */
  count: number;
  /** 又能自己做、又能在格连商店买的，走哪边；不写是自己做 */
  way?: 'craft' | 'glenn';
}

/** 物品编号 → 想要几件 */
export type Wishes = Readonly<Record<string, Wish>>;
/** 逐件修改，null 是移出清单；别处同时改的其他物品不受影响 */
export type WishChanges = Readonly<Record<string, Wish | null>>;

export const MAX_WISH_COUNT = 999;
/** 资料里碎钱的叫法 */
export const COINS = '碎钱';

export type WishSection = 'craft' | 'glenn' | 'other';

export interface WishRow {
  id: string;
  item: LivingItem;
  count: number;
}

export function withWishChanges(wishes: Wishes, changes: WishChanges): Wishes {
  const next: Record<string, Wish> = { ...wishes };
  for (const [id, change] of Object.entries(changes)) {
    if (change) next[id] = change;
    else delete next[id];
  }
  return next;
}

/** 又能自己做、又能在格连商店买，由用户选走哪边 */
export const hasTwoWays = (item: LivingItem) => item.craft !== undefined && item.glenn !== undefined;

export function wishSection(item: LivingItem, wish: Wish): WishSection {
  if (hasTwoWays(item)) return wish.way ?? 'craft';
  if (item.craft) return 'craft';
  return item.glenn !== undefined ? 'glenn' : 'other';
}

/** 这份图鉴里想要的物品，按怎么获得分三段，段内按图鉴的顺序；不在这份资料里的不算 */
export function groupWishes(catalog: LivingCatalog, wishes: Wishes): Record<WishSection, WishRow[]> {
  const groups: Record<WishSection, WishRow[]> = { craft: [], glenn: [], other: [] };
  for (const item of catalog.items) {
    const id = String(item.id);
    const wish = wishes[id];
    if (wish) groups[wishSection(item, wish)].push({ id, item, count: wish.count });
  }
  return groups;
}

/** 自己做的那些一共要哪些材料（中文名），多的在前 */
export function wishMaterials(catalog: LivingCatalog, rows: readonly WishRow[]): { name: string; count: number }[] {
  const totals = new Map<string, number>();
  for (const { item, count } of rows) {
    for (const [material, each] of Object.entries(item.craft ?? {})) {
      const name = catalog.materialName(material);
      totals.set(name, (totals.get(name) ?? 0) + each * count);
    }
  }
  return [...totals].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count);
}

/** 一段一共要花多少，每种货币（中文名）一笔；自己做的不花钱，资料里没有价格的不算 */
export function wishPrices(section: WishSection, rows: readonly WishRow[]): { currency: string; amount: number }[] {
  if (section === 'craft') return [];
  const totals = new Map<string, number>();
  for (const { item, count } of rows) {
    const [currency, each] = section === 'glenn' ? [COINS, item.glenn] : [item.currency, item.price];
    if (currency && each !== undefined) totals.set(currency, (totals.get(currency) ?? 0) + each * count);
  }
  return [...totals].map(([currency, amount]) => ({ currency, amount }));
}
