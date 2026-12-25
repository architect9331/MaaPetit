/**
 * 按账号的友邻记录：每位友邻的送礼偏好解锁了哪些，入住了没有，最近哪天送过。
 *
 * 存在应用数据目录 `config/neighbors/CN/<uid>.json`，还没有识别到游戏账号时用 `config/neighbors/default.json`，
 * 识别到的第一个账号会接手它。桌面端和局域网页面读写同一份。
 */
import type { GiftReaction } from '@/utils/neighborGifts';
import { command, query } from './hostClient';

/** 礼物或标签的中文名（和游戏里一样）→ 解锁了没有；没写的是不知道 */
export type FoundGifts = Partial<Record<GiftReaction, Readonly<Record<string, boolean>>>>;
/** 友邻编号 → 解锁了哪些；没有这位友邻是从没记过 */
export type NeighborsFound = Readonly<Record<string, FoundGifts>>;
/** 只改写到的，null 是改回不知道 */
export interface NeighborChanges {
  found?: Readonly<Record<string, Partial<Record<GiftReaction, Readonly<Record<string, boolean | null>>>>>>;
  settled?: Readonly<Record<string, boolean | null>>;
  sent?: Readonly<Record<string, SentGift | null>>;
}

/** 最近送的一次：游戏里的哪一天，送了什么（不知道时为 null） */
export interface SentGift {
  day: string;
  gift: string | null;
}

export interface NeighborRecordView {
  account_key: string;
  found: NeighborsFound;
  /** 友邻编号 → 入住了没有；没有的是不知道 */
  settled: Readonly<Record<string, boolean>>;
  sent: Readonly<Record<string, SentGift>>;
}

export function fetchNeighborRecord(): Promise<NeighborRecordView> {
  return query<NeighborRecordView>('get_neighbors', '/neighbors');
}

/** `accountKey` 是页面上显示的那个账号，扫描时是游戏里登录的账号 */
export function updateNeighborRecord(accountKey: string, changes: NeighborChanges): Promise<NeighborRecordView> {
  return command<NeighborRecordView>('update_neighbors', '/neighbors', { accountKey, changes });
}
