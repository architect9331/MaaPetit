import { useTranslation } from 'react-i18next';
import { getFlowerIconName } from '@/catalog/flowerHybrid';
import { HandbookItemIcon } from '@/components/items/HandbookItemIcon';
import type { DyeFlower } from '@/catalog/dyeLookup';

const borders: Record<string, string> = {
  common: 'ring-text-muted/60',
  blue: 'ring-[var(--mp-chip-blue-text)]',
  purple: 'ring-[var(--mp-chip-purple-text)]',
  gold: 'ring-[var(--mp-chip-gold-text)]',
};

export function DyeFlowerIcon({ flower, compact = false }: { flower: DyeFlower; compact?: boolean }) {
  const { t } = useTranslation();
  return (
    <HandbookItemIcon name={getFlowerIconName(flower.family, flower.color)}
      size={compact ? 26 : 36} rounded={compact} label={t(`handbook.labels.${flower.quality}`)}
      className={`ring-inset ${compact ? 'ring-1' : 'ring-2'} ${borders[flower.quality] ?? borders.common}`} />
  );
}
