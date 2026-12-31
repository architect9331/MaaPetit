/**
 * 家具和服饰两份物品表和它们的译名比较大，用到时才加载：先等 `loadLivingCatalogs`，再问另外两个。
 */
import type { LivingCatalog, LivingCatalogId, livingItemName } from './livingCatalog';

const loaded = new Map<LivingCatalogId, LivingCatalog>();
let itemName: typeof livingItemName | null = null;

export async function loadLivingCatalogs(sections: readonly (LivingCatalogId | null)[]): Promise<void> {
  const needed = new Set(sections);
  if (needed.has('furniture') || needed.has('clothing')) itemName ??= (await import('./livingCatalog')).livingItemName;
  if (needed.has('furniture') && !loaded.has('furniture')) {
    loaded.set('furniture', (await import('./furnitureCatalog')).furnitureCatalog);
  }
  if (needed.has('clothing') && !loaded.has('clothing')) {
    loaded.set('clothing', (await import('./clothingCatalog')).clothingCatalog);
  }
}

export function livingCatalog(section: LivingCatalogId): LivingCatalog {
  const catalog = loaded.get(section);
  if (!catalog) throw new Error(`the ${section} catalog is not loaded`);
  return catalog;
}

/** 一件家具或服饰的名字 */
export function loadedItemName(section: LivingCatalogId, id: string, language: string): string {
  return itemName!(livingCatalog(section).byId.get(id)!, language);
}
