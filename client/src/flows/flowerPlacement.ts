/** 把一块花田摆进游戏里。玩家留着的花不动：每种留几株一起告诉智能体，不够摆一整块时它不开始 */
import { placementCells, type FlowerPlantCell } from '@/catalog/flowerGarden';
import { flowerKey, getFlowerIconName } from '@/catalog/flowerHybrid';
import i18n from '@/i18n';
import { useFlowerInventory } from '@/records/flowerInventory/store';
import { startFlowerRun } from './flowerRun';

/** `resume` 接着上次停下的地方摆，`restart` 是地方已经清空，从头摆 */
export type FlowerPlacementMode = 'normal' | 'resume' | 'restart';

interface Garden {
  rows: number;
  cols: number;
  cells: readonly (FlowerPlantCell | null)[];
  obstacles: readonly boolean[];
}

export function startFlowerPlacement({ rows, cols, cells, obstacles }: Garden, mode: FlowerPlacementMode): Promise<void> {
  const { ledger } = useFlowerInventory.getState();
  const reserve = Object.fromEntries(cells.flatMap((cell) => (cell
    ? [[getFlowerIconName(cell.family, cell.color), ledger[flowerKey(cell.family, cell.color)]?.reserve ?? 0]] : [])));
  return startFlowerRun(i18n.t('flowerWorkbench.placement.title'), {
    track: true, reserve, resume: mode === 'resume', restart: mode === 'restart',
    mode: 'place', rows, cols, cells: placementCells(cells, obstacles), obstacles,
  });
}
