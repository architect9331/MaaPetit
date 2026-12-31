/**
 * 「同步万象收藏」读到的可以怎么办：存给谁，要不要先问，凭它能不能取消标记。都只看一件事，认没认准读的是谁的图鉴，所以在这里一次答完：
 * `flows/album.ts` 照着去存、去问，别处不再看 `account_certain`。
 */
import type { Whose } from '@/records/reading';

/** 智能体说的：读的是谁的图鉴，有多确定（`album/l4/album_scan.py`）。客户端当前的账号，有一页上显示着就算确定；别的账号要两页，一页可能看错 */
export interface AlbumOwner extends Whose {
  /** 什么时候开始的；以前版本的报告里没有 */
  started_at?: string;
}

export interface AlbumRights {
  /** 直接存给它；null 是说不准是谁的，一样也不存，先问玩家 */
  savesTo: string | null;
  /** 先问的话，问要不要存给它；null 是客户端当前的账号。`known`：客户端有没有报告里的那个账号 */
  asksFor: (known: boolean) => string | null;
  /** 从这以前就标着、游戏里却没有的，可以问要不要取消；null 是一个也不问 */
  unmarksBefore: string | null;
  /** 整页读全了的，没标的就是没收集 */
  whole: boolean;
}

/**
 * `answer`：问过的，玩家说存给谁。
 *
 * 没读到 UID 时，报告里的账号只是猜的；读到别的账号、又没认准时可能是看错了；以前版本的报告没说。这几种都先问。玩家答了也只是说存给谁，还是没认准
 * 读的是不是他的，所以只补充
 */
export function albumRights({ account, account_certain: certain, started_at: started }: AlbumOwner, answer: string | null = null): AlbumRights {
  const owner = (certain && account) || null;
  return {
    savesTo: owner ?? answer,
    // 问的时候遮住了中间几位，UID 看错一位玩家也看不出来：客户端没有的账号不拿来问，改问当前的
    asksFor: (known) => (known && account) || null,
    unmarksBefore: (owner && started) || null,
    whole: owner !== null,
  };
}
