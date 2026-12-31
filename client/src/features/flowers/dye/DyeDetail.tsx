import { useTranslation } from 'react-i18next';
import { HandbookLink } from '@/components/items/HandbookItem';
import { DyeSwatch } from './DyeSwatch';
import type { DyeFlower } from '@/catalog/dyeLookup';

export function DyeDetail({ flower, onLookup }: { flower: DyeFlower; onLookup: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="space-y-2 text-reading text-text-secondary">
      <div className="flex flex-wrap items-center gap-2">
        <span>{t('flowerWorkbench.dye.material')}</span>
        {flower.colors.map(color => <DyeSwatch key={color} color={color} />)}
        <span>{t('flowerWorkbench.dye.cost', { count: flower.cost })}</span>
        <span>· {t('handbook.price', { price: flower.price })}</span>
      </div>
      <HandbookLink onClick={onLookup}>{t('flowerWorkbench.dye.lookup')} ›</HandbookLink>
    </div>
  );
}
