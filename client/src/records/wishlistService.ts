/**
 * 愿望单，家具和服饰记在同一份里（两边的编号不重复）。按游戏账号存在应用数据目录
 * `config/wishlist/CN/<uid>.json`，还没有识别到游戏账号时用 `config/wishlist/default.json`，识别到的第一个账号会接手它。桌面端和局域网页面读写同一份。
 */
import { command, query } from '@/services/hostClient';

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

export interface WishlistView {
  account_key: string;
  wishes: Wishes;
}

export function fetchWishlist(): Promise<WishlistView> {
  return query<WishlistView>('get_wishlist', '/wishlist');
}

export function updateWishlist(accountKey: string, changes: WishChanges): Promise<WishlistView> {
  return command<WishlistView>('update_wishlist', '/wishlist', { accountKey, changes });
}
