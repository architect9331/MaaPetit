import { evaluateGarden } from '@/catalog/flowerGarden';
import type { SolveMultiRecipeParams, SolveMultiRecipeResult } from './flowerRequest';

/**
 * 固定外圈，从局部原有亲本和整田余量中重新选色。枚举时保留空格，生成的每个候选仍在
 * 完整画布上评分，因此跨区配对、边界外沿和共享落点不需要另作近似。
 */
export function rearrangeFlowerNeighborhood(
  params: SolveMultiRecipeParams,
  field: SolveMultiRecipeResult,
  grid: Int8Array,
  free: number[],
  remaining: number[],
  spare: number,
  critical: readonly boolean[],
  rand: () => number,
  stop: () => boolean,
  score: (changed: number[]) => void,
): boolean {
  const { rows, cols, parentColors, boundaryMode, obstacles } = field;
  const cells = Array.from(grid, v => v > 0 ? { family: params.family, color: parentColors[v - 1] } : null);
  const garden = evaluateGarden(rows, cols, cells, {
    boundaryMode, obstacles, targetFamily: params.family,
    targetColors: params.recipes.map(r => r.result), trialRoute: params.recipes[0]?.id,
  });

  // 每轮只抽部分位置竞争中心，避免总在同一块受阻区域重排。
  let center = free[0];
  let priority = -1;
  for (let t = 0; t < 16; t++) {
    const i = free[Math.floor(rand() * free.length)];
    const cell = garden.perCell[i];
    let value = rand() + Number(critical[grid[i]]) * 3;
    if (!grid[i]) value += Math.min(3, garden.spawnCompetition[i] / 4);
    else if (cell.blocked || cell.byproductJudgments) value += 3;
    else if (cell.targetJudgments <= 1) value += 2;
    if (obstacles[i - cols] || obstacles[i + cols] ||
        (i % cols && obstacles[i - 1]) || (i % cols < cols - 1 && obstacles[i + 1])) value++;
    if (value > priority) {
      center = i;
      priority = value;
    }
  }

  // 按分支数调整局部规模；有障碍时自动越过不可用格，仍允许跨区挪动。
  const width = Math.min(10, Math.max(4, Math.floor(Math.log(1024) / Math.log(remaining.length))));
  const distance = (i: number) =>
    Math.abs(Math.floor(i / cols) - Math.floor(center / cols)) + Math.abs(i % cols - center % cols);
  const region = free.map(i => ({ i, cost: i === center ? 0 : distance(i) + rand() * 2 }))
    .sort((a, b) => a.cost - b.cost).slice(0, width).map(p => p.i);
  const caps = remaining.slice();
  for (const i of region) {
    if (grid[i]) spare++;
    caps[grid[i]]++;
  }

  let visited = 0;
  function visit(depth: number, left: number): boolean {
    if (depth === region.length) {
      if ((visited++ & 31) === 0 && stop()) return false;
      score(region);
      return true;
    }
    const i = region[depth];
    const old = grid[i];
    for (let v = 0; v < caps.length; v++) {
      if (caps[v] <= 0 || (v && !left)) continue;
      grid[i] = v;
      caps[v]--;
      const complete = visit(depth + 1, left - Number(v > 0));
      caps[v]++;
      grid[i] = old;
      if (!complete) return false;
    }
    return true;
  }
  return visit(0, spare);
}
