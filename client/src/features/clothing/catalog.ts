/** 服饰图鉴目录组装；保留 utils/clothingCatalog 的动态导入边界供跨模块复用。 */
import data from '@/data/handbook/clothing.json';
import { createLivingCatalog, type LivingCatalog, type LivingCatalogData } from '@/utils/livingCatalog';
import { CLOTHING_GROUPS } from './groups';

export { CLOTHING_GROUPS } from './groups';

export function createClothingCatalog(raw: LivingCatalogData): LivingCatalog {
  return createLivingCatalog('clothing', raw, CLOTHING_GROUPS);
}

export const clothingCatalog = createClothingCatalog(data as unknown as LivingCatalogData);
