import { chestIsletIds, filterIslets } from '@/utils/handbookStarsea';

export function isletResults(region: string, query: string, unopenedOnly: boolean, opened: ReadonlySet<string>) {
  const fullRegion = filterIslets(region, '');
  // 友邻偶遇的星屿都没有宝箱，那一页不显示这个筛选，也不受它影响
  const hasChests = fullRegion.some((item) => chestIsletIds.has(item.id));
  const visible = filterIslets(region, query).filter(
    (item) => !hasChests || !unopenedOnly || (chestIsletIds.has(item.id) && !opened.has(item.id)),
  );
  return { hasChests, visible, fullRegion };
}
