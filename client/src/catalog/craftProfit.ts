import { getMaterialById, getMaterialSellPrice } from './materialPrices';

export interface CraftProfit {
  /** 做好一件卖给商店的钱（碎钱） */
  sell: number;
  /** 这些原料不做、直接卖掉的钱；分星级的按 1 星 */
  materials: number;
  /** 有原料分星级 */
  starred: boolean;
}

/** 自己做一件再卖掉，和直接卖原料比。没有卖价、不能自己做，或者有原料查不到卖价时是 null */
export function craftProfit({ sell, craft }: {
  sell?: number;
  /** 原料 id（还没有编号的新材料用名字）→ 个数 */
  craft?: Readonly<Record<string, number>>;
}): CraftProfit | null {
  if (sell === undefined || !craft) return null;
  let materials = 0;
  let starred = false;
  for (const [id, count] of Object.entries(craft)) {
    const material = getMaterialById(Number(id));
    if (!material) return null;
    materials += getMaterialSellPrice(material) * count;
    starred ||= material.sellPrices.length > 1;
  }
  return { sell, materials, starred };
}
