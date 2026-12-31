/** 植株可能还没采摘过。手填和扫描只改株数，收集状态由图鉴和万象收藏记录。 */
import type { FlowerColorId, FlowerFamilyId } from '@/catalog/flowerHybrid';
import type { FlowerInventory } from '@/records/flowerInventory';
import { useFlowerInventory } from '@/records/flowerInventory/store';

export function flowersTyped(family: FlowerFamilyId, color: FlowerColorId, count: number): void {
  useFlowerInventory.getState().setCount(family, color, count);
}

export function flowersScanned(counts: FlowerInventory): void {
  useFlowerInventory.getState().counted(counts);
}
