/**
 * 友邻穿的服饰（友邻服饰）和玩家自己穿的同名同图，但在游戏里是另一样东西：编号大 1100000。背包里分开记件数。
 */
export const neighborVersionId = (id: number | string): string => String(Number(id) + 1_100_000);
