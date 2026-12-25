import clsx from 'clsx';
import { Heart } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useWishlistStore } from '@/records/wishlistStore';

/** 家具、服饰卡片和详情上的「想要」：点一下加进愿望单，再点移出。大小和旁边的「聚合站」按钮一样 */
export function WishButton({ id, name }: { id: string; name: string }) {
  const { t } = useTranslation();
  const count = useWishlistStore((state) => state.wishes[id]?.count ?? 0);
  const change = useWishlistStore((state) => state.change);
  const wanted = count > 0;
  const action = t(wanted ? 'handbook.living.wishRemove' : 'handbook.living.wishAdd');
  return (
    <button
      type="button"
      aria-pressed={wanted}
      aria-label={`${action} · ${name}`}
      data-mp-tooltip={action}
      data-wish={count}
      onClick={() => void change({ [id]: wanted ? null : { count: 1 } })}
      className={clsx(
        'relative z-10 inline-flex items-center gap-1 h-6 px-2 rounded-sm border text-xs font-semibold hover:brightness-95 transition-all whitespace-nowrap shrink-0',
        wanted
          ? 'border-[var(--mp-selected-border)] bg-[var(--mp-accent-soft)] text-accent'
          : 'border-border bg-bg-panel text-text-secondary',
      )}
    >
      <Heart className={clsx('w-3 h-3 shrink-0', wanted && 'fill-current')} />
      <span>{count > 1 ? t('handbook.living.wishPieces', { pieces: count }) : t('handbook.living.wish')}</span>
    </button>
  );
}
