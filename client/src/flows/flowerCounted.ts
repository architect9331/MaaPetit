/** 知道手头有几株花了：玩家在卡片上填的，或者扫描数到的。手头有的一定收集过，所以一起标上 */
import { flowerKey, type FlowerColorId, type FlowerFamilyId } from '@/catalog/flowerHybrid';
import { flowerHandbook } from '@/catalog/handbookFlowers';
import type { FlowerInventory } from '@/records/flowerInventory';
import { useFlowerInventory } from '@/records/flowerInventory/store';
import { markSeen, tickMissing } from '@/records/marks/store';

/** 玩家填的，标给页面上正看着的那个账号；填 0 是又不知道有几株了，标记不动 */
export function flowersTyped(family: FlowerFamilyId, color: FlowerColorId, count: number): void {
  useFlowerInventory.getState().setCount(family, color, count);
  if (count > 0) void tickMissing(flowerHandbook, [flowerKey(family, color)]);
}

/** 扫描数到的，按 `花系:花色`。扫描不说是谁的，当作现在这个账号的 */
export function flowersScanned(counts: FlowerInventory): void {
  useFlowerInventory.getState().counted(counts);
  void markSeen(flowerHandbook, Object.keys(counts));
}
