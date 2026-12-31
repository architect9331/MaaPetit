/** 格连商店的「只看没收集的」：两本图鉴，和里面标着的 */
import { useEffect, useMemo, useState } from 'react';
import { useMarks } from '@/records/marks/store';
import type { LivingCatalog } from '@/catalog/livingCatalog';
import { shopCollection, type ShopCollection } from '@/records/listingFilters';

type Catalog = Pick<LivingCatalog, 'id' | 'items' | 'ids'>;

/** 打开开关时才加载两份物品表；它们和收集记录都读到之前是 null。收集记录变了会跟着更新 */
export function useShopCollection(enabled: boolean): ShopCollection | null {
  const [catalogs, setCatalogs] = useState<readonly Catalog[]>([]);
  const [furniture, clothing] = enabled ? catalogs : [];
  const [furnished, dressed] = [useMarks(furniture), useMarks(clothing)];

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    void Promise.all([import('@/catalog/furnitureCatalog'), import('@/catalog/clothingCatalog')])
      .then(([{ furnitureCatalog }, { clothingCatalog }]) => {
        if (active) setCatalogs([furnitureCatalog, clothingCatalog]);
      });
    return () => { active = false; };
  }, [enabled]);

  return useMemo(
    () => (furnished && dressed ? shopCollection([[furniture, furnished], [clothing, dressed]]) : null),
    [furniture, clothing, furnished, dressed],
  );
}
