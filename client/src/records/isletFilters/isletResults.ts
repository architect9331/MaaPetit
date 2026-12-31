import { chestIsletIds, filterIslets } from '@/catalog/handbookStarsea';
import type { Marked } from '@/records/marks';

export function isletResults(region: string, query: string, unopenedOnly: boolean, opened: Marked) {
  const fullRegion = filterIslets(region, '');
  // 友邻偶遇的星屿都没有宝箱，那一页不显示这个筛选，也不受它影响
  const hasChests = fullRegion.some((item) => chestIsletIds.has(item.id));
  const visible = filterIslets(region, query).filter(
    // 不知道开过哪些时，这个筛选不起作用
    (item) => !hasChests || !opened || !unopenedOnly || (chestIsletIds.has(item.id) && !opened.has(item.id)),
  );
  return { hasChests, visible, fullRegion };
}
