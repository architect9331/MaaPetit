/** 做家具要用哪些材料，它们在背包的哪个页签 */
import type { LivingCatalog } from './livingCatalog';
import { getMaterialById, type MaterialCategory, type MaterialQuality } from './materialPrices';

/** 要扫描的页签：这些材料都在这两个里，只有活动用的「新春红包封面」不知道在哪个 */
export const CRAFT_MATERIAL_TABS = ['planting', 'creatures'] as const;
/** 按常用的程度排：木头和石头在前，花和虫只有少数家具要用 */
export const CRAFT_MATERIAL_CATEGORIES = ['material', 'forage', 'crop', 'flower', 'terrestrial', 'aquatic'] as const satisfies readonly MaterialCategory[];

export interface CraftMaterial {
  id: string;
  /** 中文名 */
  name: string;
  category: MaterialCategory;
  quality: MaterialQuality;
}

/** 能用来做家具的材料。新出的、资料里还没有编号的不列：扫描和手动填都按编号记 */
export function craftMaterials(catalog: LivingCatalog): CraftMaterial[] {
  const ids = new Set(catalog.items.flatMap(({ craft }) => Object.keys(craft ?? {})));
  return [...ids].filter((id) => /^\d+$/.test(id)).map((id) => {
    const material = getMaterialById(Number(id));
    return { id, name: catalog.materialName(id), category: material?.category ?? 'material', quality: material?.quality ?? 0 };
  });
}
