/**
 * 一个账号的愿望单，家具和服饰记在同一份里（两边的编号不重复）。按游戏账号存在应用数据目录
 * `config/wishlist/CN/<uid>.json`，还没有识别到游戏账号时用 `config/wishlist/default.json`，识别到的第一个账号会接手它。
 * 桌面端和局域网页面读写同一份。界面先变，再写盘。
 */
import { createAccountRecordStore, lastRead } from '@/records/account';
import { loggers } from '@/utils/logger';
import { withWishChanges, type WishChanges, type Wishes } from './wishlist';

export const useWishlistStore = createAccountRecordStore<{ wishes: Wishes }, WishChanges>(
  'wishlist', 'line', ({ wishes }, changes) => ({ wishes: withWishChanges(wishes, changes) }),
);

/** 一次移出几件，返回放回去的办法：这期间又加回来的不动，换了账号也放回原来的账号，照那个账号现在存着的算。没存下就还在，返回 null */
export async function removeWishes(ids: readonly string[]): Promise<(() => Promise<void>) | null> {
  const state = useWishlistStore.getState();
  const shown = lastRead(state);
  if (!shown) return null;
  const { change, read } = state;
  const { accountKey, wishes } = shown;
  const removed = Object.fromEntries(ids.flatMap((id) => (wishes[id] ? [[id, wishes[id]]] : [])));
  if (!(await change(Object.fromEntries(Object.keys(removed).map((id) => [id, null]))))) return null;
  return async () => {
    const shownNow = lastRead(useWishlistStore.getState());
    try {
      const now = shownNow?.accountKey === accountKey ? shownNow : await read(accountKey);
      await change(Object.fromEntries(Object.entries(removed).filter(([id]) => !now.wishes[id])), accountKey);
    } catch (error) {
      loggers.app.warn('读取 wishlist 记录失败:', error); // 不知道那个账号现在有哪些，就不放回
    }
  };
}
