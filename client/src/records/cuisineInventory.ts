/**
 * 读库存记录：每种食材有三种状态。
 * - 有数量：这次扫描读到的（items）。
 * - 这次没认出：扫描看到了但没读全的格子（unresolved），数量未知。
 * - 不在这次覆盖范围内：扫描没覆盖整个列表时（coverage 为 partial），没看到的食材可能还有；
 *   以前读到的数量沿用在 carried 里，只用来显示。
 *
 * 未知既不当成 0，也不当成有货。判断够不够时同时算下界（只算这次读到的）和上界（未知按可能有货算）：
 * 下界够就是够，上界都不够才是不够，其余是不确定。
 */
import type { CuisineInventory, UnresolvedStack } from './cuisineRecordService';
import { cookingItems } from '@/catalog/handbookCooking';
import { getMaterialById } from '@/catalog/materialPrices';

/** 这种材料有几个星级：生物类分 1～3 星，其余只有一个数 */
export function starSlots(id: string): number {
  return getMaterialById(Number(id))?.sellPrices.length === 3 ? 3 : 1;
}

export function isPartial(inventory: CuisineInventory | null): boolean {
  return inventory?.coverage === 'partial';
}

export function unresolvedStacks(inventory: CuisineInventory | null): UnresolvedStack[] {
  return inventory?.unresolved ?? [];
}

function qualityOf(id: string): number | undefined {
  return getMaterialById(Number(id))?.quality ?? cookingItems[id]?.quality;
}

/** 一个没读全的格子可能是这种食材：认出了就看编号，没认出就看品质（漏检的位置什么都可能是） */
export function mayBe(stack: UnresolvedStack, id: string): boolean {
  if (stack.material) return stack.material === id;
  if (stack.rank === null) return true;
  const quality = qualityOf(id);
  return quality === undefined || quality === stack.rank;
}

/** 这次读到的数量（各星级加起来），是下界 */
export function knownTotal(inventory: CuisineInventory | null, id: string): number {
  return (inventory?.items[id] ?? []).reduce((sum, count) => sum + count, 0);
}

/**
 * 最多可能有多少：覆盖不完整时没有上限；否则加上可能是它的没读全的格子，
 * 数量没读清的格子按没有上限算。
 */
export function possibleTotal(inventory: CuisineInventory | null, id: string): number {
  if (!inventory) return 0;
  if (isPartial(inventory)) return Infinity;
  let total = knownTotal(inventory, id);
  for (const stack of unresolvedStacks(inventory)) {
    if (mayBe(stack, id)) total += stack.count ?? Infinity;
  }
  return total;
}

/** 库存页一行食材的三种状态，按星级（1★、2★、3★，没有星级的只有一项） */
export interface StockLevels {
  /** 这次读到的数量 */
  counts: number[];
  /** 不在这次覆盖范围内、沿用以前的数量；没有时为 0 */
  carried: number[];
  /** 这一级有没读清数量的格子 */
  unknown: boolean[];
  /** 有没读清星级的格子（只对有星级的食材） */
  unknownStars: boolean;
}

/** 库存页要列出的食材：这次读到的、沿用旧数量的，以及认出了但没读清数量的 */
export function stockLevels(inventory: CuisineInventory | null): Map<string, StockLevels> {
  const rows = new Map<string, StockLevels>();
  if (!inventory) return rows;
  const row = (id: string, size: number): StockLevels => {
    let entry = rows.get(id);
    if (!entry) {
      entry = { counts: Array(size).fill(0), carried: Array(size).fill(0), unknown: Array(size).fill(false), unknownStars: false };
      rows.set(id, entry);
    }
    return entry;
  };
  for (const [id, counts] of Object.entries(inventory.items)) row(id, counts.length).counts = [...counts];
  if (isPartial(inventory)) {
    for (const [id, counts] of Object.entries(inventory.carried ?? {})) {
      const entry = row(id, counts.length);
      if (entry.carried.length === counts.length) entry.carried = [...counts];
    }
  }
  for (const stack of unresolvedStacks(inventory)) {
    if (!stack.material) continue;
    const size = rows.get(stack.material)?.counts.length ?? (stack.stars ? 3 : starSlots(stack.material));
    const entry = row(stack.material, size);
    if (size === 1) entry.unknown[0] = true;
    else if (stack.stars) entry.unknown[Math.min(stack.stars, 3) - 1] = true;
    else entry.unknownStars = true;
  }
  return rows;
}
