/** 家具「材料库存」：做家具要用的材料，和背包里各有多少 */
import type { CuisineInventory } from '@/services/cuisineRecordService';
import { findInBag, materialShelf, type BagSectionId, type BagShelves } from './bagLiving';
import { starSlots, stockLevels, type StockLevels } from './cuisineInventory';
import type { LivingCatalog } from './livingCatalog';
import { getMaterialById, type MaterialCategory, type MaterialQuality } from './materialPrices';

/** 这些材料都在背包的这两个页签里 */
export const CRAFT_MATERIAL_TABS = ['planting', 'creatures'] as const satisfies readonly BagSectionId[];
/** 按常用的程度排：木头和石头在前，花和虫只有少数家具要用 */
export const CRAFT_MATERIAL_CATEGORIES = ['material', 'forage', 'crop', 'flower', 'terrestrial', 'aquatic'] as const satisfies readonly MaterialCategory[];

export interface CraftMaterial {
  id: string;
  /** 中文名 */
  name: string;
  category: MaterialCategory;
  quality: MaterialQuality;
}

/** 能用来做家具的材料。不在材料表里的（活动用的「新春红包封面」）不列 */
export function craftMaterials(catalog: LivingCatalog): CraftMaterial[] {
  const ids = new Set(catalog.items.flatMap(({ craft }) => Object.keys(craft ?? {})));
  return [...ids].flatMap((id) => {
    const material = getMaterialById(Number(id));
    return material ? [{ id, name: material.name, category: material.category, quality: material.quality }] : [];
  });
}

export interface CraftStock {
  levels: StockLevels;
  /** 沿用的旧数量是什么时候读到的，毫秒 */
  carriedAt: number | null;
}

/** 每种材料有多少。能做菜的和料理「库存」是同一个数，按星级分开；其余是背包里的件数。没有的是 0 */
export function craftStock(materials: readonly CraftMaterial[], shelves: BagShelves, ingredients: CuisineInventory | null): Map<string, CraftStock> {
  const stove = stockLevels(ingredients);
  const carriedAt = shelves.ingredients?.carried?.at ?? null;
  const empty = (slots: number): StockLevels => ({
    counts: Array(slots).fill(0), carried: Array(slots).fill(0), unknown: Array(slots).fill(false), unknownStars: false,
  });
  return new Map(materials.map(({ id }): [string, CraftStock] => {
    if (materialShelf(id) === 'ingredients') return [id, { levels: stove.get(id) ?? empty(starSlots(id)), carriedAt }];
    const entry = findInBag(shelves, id);
    const levels = empty(1);
    if (entry?.count === null) levels.unknown[0] = true;
    else if (entry) (entry.old ? levels.carried : levels.counts)[0] = entry.count;
    return [id, { levels, carriedAt: entry?.old ? entry.at : null }];
  }));
}
