import { CUSTOM_GARDEN_MAX_SIZE, CUSTOM_GARDEN_MIN_SIZE, type FlowerPlan } from '@/utils/flowerPlan';

/** 左上角对齐。手绘与障碍按相同坐标裁切，自动排阵仍由求解器重算。 */
export function resizeGarden(plan: FlowerPlan, height: number, width: number): FlowerPlan {
  if (!Number.isInteger(height) || !Number.isInteger(width)) return plan;
  const clamp = (n: number) => Math.max(CUSTOM_GARDEN_MIN_SIZE, Math.min(CUSTOM_GARDEN_MAX_SIZE, n));
  const rows = clamp(height);
  const cols = clamp(width);
  const { customRows, customCols, customObstacles, manualCells } = plan;
  if (rows === customRows && cols === customCols) return plan;
  function resize<T>(source: readonly T[], empty: T): T[] {
    const result = new Array<T>(rows * cols).fill(empty);
    for (let y = 0; y < Math.min(rows, customRows); y++) {
      for (let x = 0; x < Math.min(cols, customCols); x++) {
        result[y * cols + x] = source[y * customCols + x] ?? empty;
      }
    }
    return result;
  }
  return {
    ...plan, customRows: rows, customCols: cols,
    customObstacles: resize(customObstacles, false),
    manualCells: manualCells && resize(manualCells, null),
  };
}
