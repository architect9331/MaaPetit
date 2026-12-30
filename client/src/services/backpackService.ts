/**
 * 按账号的背包：「扫描背包」数出来的物品，每个页签一份。
 *
 * 存储在应用数据目录 `config/backpack/CN/<uid>.json`，还没有识别到游戏账号时用 `config/backpack/default.json`，
 * 桌面端和局域网 Web 读写同一份。食材不在这几份里，只记在同一个文件的食材库存（料理「库存」，
 * 平时通过 `cuisineRecordService` 读写），一种食材只有一个数量。
 */
import type { BagSectionId } from '@/utils/bagLiving';
import type { CuisineInventory, UnresolvedStack } from './cuisineRecordService';
import { command, query } from './hostClient';

/** 物品 id → 件数；null 是在背包里但没看清数量 */
export type BackpackItems = Record<string, number | null>;

/** 一类物品的一次扫描 */
export interface BackpackScan {
  items: BackpackItems;
  /** 没认准的格数 */
  unknown: number;
}
export type BackpackScans = Partial<Record<BagSectionId, BackpackScan>>;

/** 一次扫描里的食材。没扫的页签里的食材，数量不动 */
export interface ScannedIngredients {
  /** 食材 id → 各星级的数量 */
  items: Record<string, number[]>;
  /** 认出了食材，没看清数量或星级的格子 */
  unresolved: (UnresolvedStack & { material: string })[];
  /** 能看全这种食材的页签读完了，也没有没认准的格子，却没看到它：已经用完 */
  gone: string[];
  /** 能看全这种食材的页签里有没认准的格子，可能就是它：没读到的星级只能算旧数，不管这次有没有看到它 */
  doubtful: string[];
  /** 所有食材都这样看过：这就是完整的库存 */
  full: boolean;
}

export interface BackpackSection extends BackpackScan {
  source: 'scan';
  updated_at: string;
  /** 这次没看到、因为有格子没认准而沿用的旧件数；没有这个字段表示没有 */
  carried?: BackpackItems;
  /** carried 里最早的件数是什么时候读到的 */
  carried_at?: string;
}
export type BackpackSections = Partial<Record<BagSectionId, BackpackSection>>;

export interface BackpackView {
  selected_key: string;
  active_key: string | null;
  sections: BackpackSections;
  /** 食材库存；没有记录或读不出来时为 null */
  ingredients: CuisineInventory | null;
}

/** 当前游戏账号的背包 */
export function fetchBackpack(): Promise<BackpackView> {
  return query<BackpackView>('get_backpack', '/backpack');
}

/** 存下扫到的几类和食材，另外的保持不变。`accountKey` 是扫描时登录的账号，不是现在客户端打开的账号 */
export function saveBackpackScan(accountKey: string, sections: BackpackScans, ingredients: ScannedIngredients): Promise<BackpackView> {
  return command<BackpackView>('save_backpack_scan', '/backpack/scan', { accountKey, sections, ingredients });
}
