import { create } from 'zustand';
import {
  fetchWishlist,
  updateWishlist,
  type WishChanges,
  type Wishes,
} from '@/services/wishlistService';
import { watchJournal } from '@/services/hostClient';
import { withWishChanges } from '@/utils/wishlist';
import { loggers } from '@/utils/logger';

interface WishlistState {
  /** 清单记在哪个账号下；null 表示还没读到，这时不能改 */
  accountKey: string | null;
  wishes: Wishes;
  /** 上一次读取或保存没成功 */
  failed: boolean;
  load: () => Promise<void>;
  /** 界面先变，再依次写盘；写盘失败时按磁盘上的重新读 */
  change: (changes: WishChanges) => Promise<void>;
}

let unwatch: (() => void) | null = null;
let loads = 0;
/** 还没写完的修改个数，和排着队的最后一次写盘 */
let pending = 0;
let queue: Promise<unknown> = Promise.resolve();

export const useWishlistStore = create<WishlistState>((set, get) => ({
  accountKey: null,
  wishes: {},
  failed: false,
  load: async () => {
    const request = ++loads;
    try {
      unwatch ??= watchJournal('wishlist-changed', () => void get().load());
      await queue;
      const view = await fetchWishlist();
      // 有更晚的读取，或者读的时候又改了（写完会再通知一次）：这次读到的已经旧了
      if (request !== loads || pending > 0) return;
      set({ accountKey: view.account_key, wishes: view.wishes, failed: false });
    } catch (error) {
      loggers.app.warn('读取愿望单失败:', error);
      if (request === loads) set({ failed: true });
    }
  },
  change: async (changes) => {
    const { accountKey } = get();
    if (accountKey === null) return;
    set(({ wishes }) => ({ wishes: withWishChanges(wishes, changes) }));
    pending += 1;
    const saved = queue
      .then(() => updateWishlist(accountKey, changes))
      .finally(() => { pending -= 1; });
    queue = saved.catch(() => {});
    try {
      await saved;
      // 不等 wishlist-changed 再读一次：局域网页面的推送可能晚到或断开
      if (pending === 0) set({ failed: false });
    } catch (error) {
      loggers.app.warn('保存愿望单失败:', error);
      await get().load();
      set({ failed: true });
    }
  },
}));

/** 一次移出几件，返回放回去的办法：这期间又加回来的不动，换了账号也放回原来的账号 */
export function removeWishes(ids: readonly string[]): () => void {
  const { accountKey, wishes, change } = useWishlistStore.getState();
  const removed = Object.fromEntries(ids.flatMap((id) => (wishes[id] ? [[id, wishes[id]]] : [])));
  void change(Object.fromEntries(Object.keys(removed).map((id) => [id, null])));
  return () => {
    const now = useWishlistStore.getState();
    if (now.accountKey === accountKey) {
      void change(Object.fromEntries(Object.entries(removed).filter(([id]) => !now.wishes[id])));
    } else if (accountKey !== null) {
      updateWishlist(accountKey, removed).catch((error: unknown) => loggers.app.warn('保存愿望单失败:', error));
    }
  };
}
