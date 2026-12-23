import clsx from 'clsx';
import { Check, Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useCraftRun } from '@/services/craftQueueService';
import { useCraftQueueStore } from '@/stores/craftQueueStore';
import { useWishlistStore } from '@/stores/wishlistStore';
import { MAX_CRAFT_KINDS } from '@/utils/craftQueue';
import type { LivingItem } from '@/utils/livingCatalog';
import { livingButton } from './livingCardInfo';

/**
 * 「+ 自动制作」：把能自己做的家具加进制作队列，已在队列里时显示「✓ 自动制作」，再点一下移出，和菜谱卡片上的
 * 「+ 自动做菜」一样。愿望单里写了几件就加几件，否则加一件，件数在「自动制作」页签里改。做不了的不显示。
 */
export function CraftButton({ item, name }: { item: LivingItem; name: string }) {
  const { t } = useTranslation();
  const id = String(item.id);
  const queued = useCraftQueueStore((state) => state.entries.find((entry) => entry.id === id)?.count ?? 0);
  const full = useCraftQueueStore((state) => state.entries.length >= MAX_CRAFT_KINDS);
  const busy = useCraftRun((state) => state.busy);
  const wished = useWishlistStore((state) => state.wishes[id]?.count ?? 1);
  if (!item.craft) return null;
  const added = queued > 0;
  const tip = busy ? t('craftQueue.busyTip')
    : added ? t('craftQueue.addedTip', { count: queued })
      : full ? t('craftQueue.full', { count: MAX_CRAFT_KINDS })
        : t('craftQueue.addTip', { count: wished });
  const toggle = () => {
    const { add, remove } = useCraftQueueStore.getState();
    if (added) remove(id);
    else add([{ id, count: wished }]);
  };
  return (
    <button
      type="button"
      aria-pressed={added}
      aria-label={`${tip} · ${name}`}
      data-mp-tooltip={tip}
      data-craft-toggle={queued}
      disabled={busy || (!added && full)}
      onClick={toggle}
      className={clsx(livingButton(added), 'disabled:cursor-not-allowed disabled:opacity-40')}
    >
      {added ? <Check className="w-3 h-3 shrink-0" /> : <Plus className="w-3 h-3 shrink-0" />}
      <span>{t('craftQueue.tab')}</span>
    </button>
  );
}
