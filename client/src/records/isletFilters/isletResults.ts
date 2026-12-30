import type { Marked } from '@/records/marks';
import { chestIsletIds, filterIslets } from '@/catalog/handbookStarsea';
import { matchesPlan, type Plan } from './planner';

export function isletResults(
  region: string,
  query: string,
  unopenedOnly: boolean,
  opened: Marked,
  plan?: Plan,
) {
  const fullRegion = filterIslets(region, '');
  // 友邻偶遇的星屿都没有宝箱，那一页不显示这个筛选，也不受它影响
  const hasChests = fullRegion.some((item) => chestIsletIds.has(item.id));
  const visible = filterIslets(region, query).filter(
    (item) => (!hasChests || !opened || !unopenedOnly || (chestIsletIds.has(item.id) && !opened.has(item.id)))
      && (!plan || matchesPlan(item, plan.targets, plan.caught, opened, plan.missingOnly)),
  );
  return { hasChests, visible, fullRegion };
}
