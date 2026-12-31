import { MAX_WISH_COUNT } from '@/records/wishlist/wishlist';
import type { Wishes } from '@/records/wishlist/wishlist';
import { useWishlistStore } from '@/records/wishlist/wishlistStore';
import { ME, type RecordPages } from '../pages';

const WISHES: Wishes = { 1142: { count: 1 }, 1836: { count: MAX_WISH_COUNT, way: 'glenn' } };
type Told = { account_key: string; wishes: Wishes; left_out?: number };

export default {
  open: () => useWishlistStore.getState().load(),
  changes: [
    [() => useWishlistStore.getState().change(WISHES), { account_key: ME, wishes: WISHES } satisfies Told],
    [() => useWishlistStore.getState().change({ 1142: null }), { account_key: ME, wishes: {}, left_out: 1 } satisfies Told],
  ],
  shown: () => {
    const { accountKey, wishes, leftOut } = useWishlistStore.getState().record!;
    return { account_key: accountKey, wishes, left_out: leftOut };
  },
} satisfies RecordPages;
