import clsx from 'clsx';
import { Heart } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useRecordNotice } from '@/records/account/store';
import { useWishlistStore } from '@/records/wishlist/store';
import { livingButton } from './livingCardInfo';

/** 家具、服饰卡片和详情上的「想要」：点一下加进愿望单，再点移出；不知道愿望单里有什么时不能点。大小和旁边的「聚合站」按钮一样 */
export function WishButton({ id, name }: { id: string; name: string }) {
  const { t } = useTranslation();
  const count = useWishlistStore(({ record }) => record && (record.wishes[id]?.count ?? 0));
  const notice = useRecordNotice(useWishlistStore);
  const change = useWishlistStore((state) => state.change);
  const wanted = Boolean(count);
  const action = t(wanted ? 'handbook.living.wishRemove' : 'handbook.living.wishAdd');
  return (
    <button
      type="button"
      aria-pressed={count === null ? undefined : wanted}
      aria-label={`${action} · ${name}`}
      data-mp-tooltip={count === null ? notice?.text : action}
      data-wish={count ?? 'unknown'}
      disabled={count === null}
      onClick={() => void change({ [id]: wanted ? null : { count: 1 } })}
      className={livingButton(wanted)}
    >
      <Heart className={clsx('w-3 h-3 shrink-0', wanted && 'fill-current')} />
      <span>{count && count > 1 ? t('handbook.living.wishPieces', { pieces: count }) : t('handbook.living.wish')}</span>
    </button>
  );
}
