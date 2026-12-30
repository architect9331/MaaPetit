/** 家具图鉴的分组与目录组装；公共图鉴和动态加载经由 utils/furnitureCatalog 复用。 */
import data from '@/data/handbook/furniture.json';
import {
  createLivingCatalog,
  type LivingCatalog,
  type LivingCatalogData,
  type LivingGroup,
} from '@/utils/livingCatalog';

const catalogData = data as unknown as LivingCatalogData;

/** 按资料里分类首次出现的顺序归组，跳过没有大类的分类键。 */
export function buildFurnitureGroups(kinds: LivingCatalogData['kinds']): LivingGroup[] {
  const groups = new Map<string, string[]>();
  for (const [kind, { group }] of Object.entries(kinds)) {
    if (!group) continue;
    const list = groups.get(group);
    if (list) list.push(kind);
    else groups.set(group, [kind]);
  }
  return [...groups].map(([id, kindIds]): LivingGroup => ({ id, kinds: kindIds }));
}

export function createFurnitureCatalog(raw: LivingCatalogData): LivingCatalog {
  return createLivingCatalog('furniture', raw, buildFurnitureGroups(raw.kinds));
}

export const furnitureCatalog = createFurnitureCatalog(catalogData);
