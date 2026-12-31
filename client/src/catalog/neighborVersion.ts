import type { ItemId } from './backpackItemIds';
import type { LivingEntry } from './livingLookup';

const APART = 1_100_000;

/**
 * 友邻穿的服饰（友邻服饰）和玩家自己穿的同名同图，但在游戏里是另一样东西：编号大 1100000。背包里分开记件数。
 */
export const neighborVersionId = (id: number | string): ItemId => `${Number(id) + APART}`;

/** 送给友邻的是哪一件：服饰只能送友邻版，别的就是它自己。`living` 是它在家具和服饰资料里的那一条，不在里面时没有 */
export const givenId = (id: ItemId, living: Pick<LivingEntry, 'catalog'> | undefined): ItemId => (living?.catalog.id === 'clothing' ? neighborVersionId(id) : id);

/** 一件服饰是哪件普通款的友邻版；本来就是普通款的是 null */
export const ownVersionId = (id: string): ItemId | null => (Number(id) > APART ? `${Number(id) - APART}` : null);
