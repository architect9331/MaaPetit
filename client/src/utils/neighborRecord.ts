/** 友邻记录里的送礼偏好：解锁了几条、这一条解锁了没有 */
import type { FoundGifts, NeighborsFound } from '@/services/neighborRecordService';
import type { neighbors } from './handbookNeighbors';
import { GIFT_REACTIONS, type GiftReaction } from './neighborGifts';

type Neighbor = (typeof neighbors)[number];

/** 游戏里的名字：资料里的标签前面带 # 的去掉 */
export const giftKey = (name: string): string => name.replace(/^#/, '');

export const isFound = (found: FoundGifts | undefined, reaction: GiftReaction, name: string): boolean =>
  found?.[reaction]?.[giftKey(name)] === true;

/** 解锁过喜好的，和知道入住了没有的（扫描时在星湾里看到的），肯定已经结识 */
export const metByRecord = (found: NeighborsFound, settled: Readonly<Record<string, boolean>>): string[] => [...new Set([
  ...Object.keys(found).filter((id) => Object.values(found[id]).some((gifts) => Object.values(gifts).includes(true))),
  ...Object.keys(settled),
])];

/** 解锁了几条、一共几条；这位友邻没有记录时是 null，不能说成一条都没解锁 */
export function foundCount(neighbor: Neighbor, found: FoundGifts | undefined): { count: number; total: number } | null {
  if (!found) return null;
  const gifts = GIFT_REACTIONS.flatMap((reaction) => neighbor.gifts[reaction].map(({ name }) => isFound(found, reaction, name)));
  return { count: gifts.filter(Boolean).length, total: gifts.length };
}
