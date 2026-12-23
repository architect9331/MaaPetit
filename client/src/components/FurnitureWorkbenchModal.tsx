/** 「家具」页面：第一个页签是家具图鉴，家具自己的功能作为页签加在这里（extraTabs） */
import { useTranslation } from 'react-i18next';
import { useCraftQueueStore } from '@/stores/craftQueueStore';
import { CRAFT_MATERIAL_TABS } from '@/utils/craftMaterials';
import { furnitureCatalog } from '@/utils/furnitureCatalog';
import { CraftQueuePanel } from './living/CraftQueuePanel';
import { LivingHandbook, type LivingPageProps } from './living/LivingHandbook';
import { MaterialStockPanel } from './living/MaterialStockPanel';

export function FurnitureWorkbenchModal(props: LivingPageProps) {
  const { t } = useTranslation();
  const queued = useCraftQueueStore((state) => state.entries.length);
  const craftLabel = t('craftQueue.tab');
  return (
    <LivingHandbook
      {...props}
      catalog={furnitureCatalog}
      title={t('handbook.living.furniture')}
      browseLabel={t('handbook.living.furnitureTab')}
      pillLabel={t('handbook.living.furniturePill')}
      extraTabs={[{
        id: 'materials',
        label: t('materialStock.tab'),
        beforeWishlist: true,
        bagSections: CRAFT_MATERIAL_TABS,
        content: () => <MaterialStockPanel catalog={furnitureCatalog} />,
      }, {
        id: 'craft',
        label: queued ? `${craftLabel} · ${queued}` : craftLabel,
        content: (onOpen) => <CraftQueuePanel catalog={furnitureCatalog} onOpen={onOpen} />,
      }]}
    />
  );
}
