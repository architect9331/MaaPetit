/** 「家具」页面：第一个页签是家具图鉴，家具自己的功能作为页签加在这里（extraTabs） */
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { furnitureCatalog } from '@/catalog/furnitureCatalog';
import { resumeCraftQueue } from '@/flows/craftQueue';
import { useCraftQueueStore } from '@/records/craftQueue/store';
import { CRAFT_MATERIAL_TABS } from '@/catalog/craftMaterials';
import { CraftQueuePanel } from './CraftQueuePanel';
import { LivingHandbook, type LivingPageProps } from './LivingHandbook';
import { MaterialStockPanel } from './MaterialStockPanel';

export function FurnitureWorkbenchModal(props: LivingPageProps) {
  const { t } = useTranslation();
  useEffect(() => {
    if (props.open) void resumeCraftQueue(furnitureCatalog);
  }, [props.open]);
  const queued = useCraftQueueStore((state) => state.entries.length);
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
        label: t('craftQueue.tab'),
        count: queued,
        bagSections: CRAFT_MATERIAL_TABS,
        content: (onOpen) => <CraftQueuePanel catalog={furnitureCatalog} onOpen={onOpen} />,
      }]}
    />
  );
}
