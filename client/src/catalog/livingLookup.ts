/**
 * 按中文名找一件家具或服饰。友邻手册里只有名字，不知道它在哪一份图鉴里。
 *
 * 两份资料比较大，用到时才加载。
 */
import type { LivingCatalog, LivingItem } from './livingCatalog';

export interface LivingEntry {
  catalog: LivingCatalog;
  item: LivingItem;
}

export type LivingEntries = ReadonlyMap<string, LivingEntry>;

let loading: Promise<LivingEntries> | null = null;

export function loadLivingEntries(): Promise<LivingEntries> {
  loading ??= Promise.all([import('./furnitureCatalog'), import('./clothingCatalog')])
    .then(([{ furnitureCatalog }, { clothingCatalog }]) => new Map(
      [furnitureCatalog, clothingCatalog].flatMap((catalog) =>
        catalog.items.map((item) => [item.name, { catalog, item }] as const)),
    ))
    .catch((error) => {
      loading = null; // 下次打开时再试
      throw error;
    });
  return loading;
}
