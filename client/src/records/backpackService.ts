/**
 * 按账号的背包：「扫描背包」数出来的家具和服饰。
 *
 * 存储在应用数据目录 `config/backpack/CN/<uid>.json`，还没有识别到游戏账号时用 `config/backpack/default.json`，
 * 桌面端和局域网 Web 读写同一份。同一个文件里的食材库存通过 `cuisineRecordService` 读写。
 */
import type { LivingCatalogId } from '@/catalog/livingCatalog';
import { command, query } from '@/services/hostClient';

/** 图鉴 id → 件数；null 是在背包里但没看清数量 */
export type BackpackItems = Record<string, number | null>;

/** 一类物品的一次扫描 */
export interface BackpackScan {
  items: BackpackItems;
  /** 没认准的格数 */
  unknown: number;
}
export type BackpackScans = Partial<Record<LivingCatalogId, BackpackScan>>;

export interface BackpackSection extends BackpackScan {
  source: 'scan';
  updated_at: string;
  /** 这次没看到、因为有格子没认准而沿用的旧件数；没有这个字段表示没有 */
  carried?: BackpackItems;
  /** carried 里最早的件数是什么时候读到的 */
  carried_at?: string;
}
export type BackpackSections = Partial<Record<LivingCatalogId, BackpackSection>>;

export interface BackpackView {
  selected_key: string;
  active_key: string | null;
  sections: BackpackSections;
}

/** 当前游戏账号的背包 */
export function fetchBackpack(): Promise<BackpackView> {
  return query<BackpackView>('get_backpack', '/backpack');
}

/** 存下扫到的几类，另外的保持不变。`accountKey` 是扫描时登录的账号，不是现在客户端打开的账号 */
export function saveBackpackScan(accountKey: string, sections: BackpackScans): Promise<BackpackView> {
  return command<BackpackView>('save_backpack_scan', '/backpack/scan', { accountKey, sections });
}
