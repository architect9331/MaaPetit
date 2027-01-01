/**
 * 一个账号的友邻记录：每位友邻的送礼偏好解锁了哪些，入住了没有，最近哪天送过。
 *
 * 存在应用数据目录 `config/neighbors/CN/<uid>.json`，还没有识别到游戏账号时用 `config/neighbors/default.json`，
 * 识别到的第一个账号会接手它。桌面端和局域网页面读写同一份。
 */
import type { ItemId } from '@/catalog/backpackItemIds';
import type { GiftReaction } from '@/catalog/neighborGifts';
import { loggers } from '@/utils/logger';
import { createAccountRecordStore } from '@/records/account';

/** 一条喜好在记录里怎么认：东西按编号，标签没有编号，按它的名字。由 `giftKey` 给出，写成东西的名字编译不过 */
export type GiftKey = ItemId | `#${string}`;
/** 解锁了没有；没写的是不知道 */
export type FoundGifts = Partial<Record<GiftReaction, Readonly<Record<GiftKey, boolean>>>>;
/** 友邻编号 → 解锁了哪些；没有这位友邻是从没记过 */
export type NeighborsFound = Readonly<Record<string, FoundGifts>>;
/** 只改写到的，null 是改回不知道 */
export interface NeighborChanges {
  found?: Readonly<Record<string, Partial<Record<GiftReaction, Readonly<Record<GiftKey, boolean | null>>>>>>;
  settled?: Readonly<Record<string, boolean | null>>;
  sent?: Readonly<Record<string, GivenGift | null>>;
}

/** 最近送的一次 */
export interface SentGift {
  /** 游戏里的哪一天 */
  day: string;
  /** 送了什么；不知道时为 null */
  gift: ItemId | null;
  /** 这次解锁的喜好 */
  learned?: { kind: GiftReaction; key: GiftKey };
  /** 在别人店里买的，算在当天能买的件数里 */
  bought?: true;
}

/** 要记下的一次。`uses` 是背包里用掉的，编号 → 几件：宿主从同一个账号的背包里减掉，撤销时加回去 */
export interface GivenGift extends SentGift {
  uses?: Readonly<Record<string, number>>;
}

export interface NeighborRecord {
  found: NeighborsFound;
  /** 友邻编号 → 入住了没有；没有的是不知道 */
  settled: Readonly<Record<string, boolean>>;
  sent: Readonly<Record<string, SentGift>>;
}

export const useNeighborRecord = createAccountRecordStore<NeighborRecord, NeighborChanges>(
  'neighbors', 'message',
);

/** 只订正这一条喜好。撤销时还原原账号的未解锁或未记录，保留之后手动改过的状态。 */
export async function markPreferenceFound(id: string, reaction: GiftReaction, key: GiftKey) {
  const { record, change, read } = useNeighborRecord.getState();
  if (!record) return null;
  const { accountKey } = record;
  const previous = record.found[id]?.[reaction]?.[key];
  if (previous === true) return null;
  const patch = (value: boolean | null) => ({ found: { [id]: { [reaction]: { [key]: value } } } });
  if (!(await change(patch(true), accountKey))) return null;
  return async () => {
    const shown = useNeighborRecord.getState().record;
    try {
      const now = shown?.accountKey === accountKey ? shown : await read(accountKey);
      if (now.found[id]?.[reaction]?.[key] === true) await change(patch(previous ?? null), accountKey);
    } catch (error) {
      loggers.app.warn('读取友邻记录失败:', error);
    }
  };
}
