/** 家具图鉴的资料。家具自己的功能（制作材料、蓝图清单）也从这里取 */
import data from '@/data/handbook/furniture.json';
import {
  createLivingCatalog,
  type LivingCatalog,
  type LivingCatalogData,
  type LivingGroup,
} from './livingCatalog';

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

function createFurnitureCatalog(raw: LivingCatalogData): LivingCatalog {
  return createLivingCatalog('furniture', raw, buildFurnitureGroups(raw.kinds));
}

export const furnitureCatalog = createFurnitureCatalog(catalogData);
