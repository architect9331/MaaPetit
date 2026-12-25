import clsx from 'clsx';
import { useTranslation } from 'react-i18next';
import type { BagEntry } from '@/utils/bagLiving';
import { livingItemName, type LivingItem } from '@/utils/livingCatalog';
import { CollectIcon } from '../handbook/CollectIcon';
import { HandbookItemIcon } from '../handbook/HandbookItemIcon';
import { qualityClass } from '../handbook/qualityClass';
import { BagBadge } from './BagControls';

const SIZES = { 48: 'size-12', 56: 'size-14', 72: 'size-[72px]', 80: 'size-20' } as const;

/** 家具和服饰的图标：底色是品质，亮着是已收集、点它切换，右下角是背包里的件数 */
export function LivingThumb({ item, size, checked, onToggle, bag = null }: {
  item: LivingItem;
  size: keyof typeof SIZES;
  checked: boolean;
  onToggle: () => void;
  bag?: BagEntry | null;
}) {
  const { t, i18n } = useTranslation();
  const quality = t(`handbook.living.qualities.${item.quality}`);
  const mark = t('handbook.markOwned');
  return (
    <BagBadge entry={bag}>
      <CollectIcon
        checked={checked}
        label={`${mark} · ${livingItemName(item, i18n.resolvedLanguage ?? i18n.language)} · ${quality}`}
        tooltip={`${quality} · ${mark}`}
        onToggle={onToggle}
        className={clsx(
          'inline-flex items-center justify-center overflow-hidden rounded-panel border p-1',
          SIZES[size],
          qualityClass(item.quality),
        )}
      >
        <HandbookItemIcon name={item.name} size={size - 8} className="!bg-transparent" />
      </CollectIcon>
    </BagBadge>
  );
}
