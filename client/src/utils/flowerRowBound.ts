import {
  createFastMultiEvalContext, fastEvaluateMultiGrid, getMultiRecipeTopology, type SolveMultiRecipeParams,
} from './flowerHybrid';

/**
 * 仅尝试排除窄田中无法同时达到判定与期望下限的情形。忽略库存、分色和孤株，
 * 放宽后仍不可行才返回 true。超时、工作量过大或存在可能达标的骨架均返回 false。
 */
export function flowerRowInfeasible(
  params: SolveMultiRecipeParams, minChecks: readonly number[], minimumYield: number,
  maxBlocked: number, stop: () => boolean,
): boolean {
  const w = Math.min(params.rows, params.cols);
  const h = Math.max(params.rows, params.cols);
  if (params.spaceMode !== 'custom' || params.boundaryMode !== 'open_grass' || params.obstacles?.some(Boolean) ||
      maxBlocked !== 0 || !Number.isFinite(minimumYield) || minimumYield <= 0 || !Number.isFinite(params.effectiveRate) ||
      !Number.isInteger(w) || !Number.isInteger(h) || w < 3 || w > 6 || h > 32 || stop()) return false;
  const n = 3 ** w;
  if (n * n * h > 6_000_000) return false;

  // 只有完全二部图（含同侧无配方）可将每侧合并为一个代表色。这样做既不改变
  // 判定总数，也不改变各落点的竞争。开放无障碍地形转置后同样成立。
  const { parentColors, targetColors } = getMultiRecipeTopology(params.recipes);
  if (minChecks.length !== targetColors.length || minChecks.some(n => !Number.isSafeInteger(n) || n < 0)) return false;
  const ctx = createFastMultiEvalContext(h, w, true, params.family, parentColors, new Set(targetColors),
    params.effectiveRate, undefined, params.recipes[0]?.id);
  const { pairRel, stride } = ctx;
  const side = (i: number) => pairRel[stride + i];
  const other = parentColors.findIndex((_, i) => side(i + 1) === 1) + 1;
  if (!other) return false;
  for (let i = 1; i < stride; i++) {
    for (let j = 1; j < stride; j++) {
      if (pairRel[i * stride + j] !== Number(side(i) !== side(j))) return false;
    }
  }

  // 无受阻时一条异侧邻边恰有两次有向判定。full 标记本行连续三格均有花的中心列。
  const pop = new Uint8Array(1 << w);
  for (let i = 1; i < pop.length; i++) pop[i] = pop[i >> 1] + (i & 1);
  const rows = Array.from({ length: n }, (_, index) => {
    let a = 0, b = 0;
    const cells = new Int8Array(w);
    for (let c = 0; c < w; c++) {
      if (index % 3 === 1) { a |= 1 << c; cells[c] = 1; }
      if (index % 3 === 2) { b |= 1 << c; cells[c] = other; }
      index = Math.floor(index / 3);
    }
    const occupied = a | b;
    const full = occupied & (occupied >> 1) & (occupied >> 2);
    return { cells, a, b, full, within: pop[(a >> 1) & b] + pop[(b >> 1) & a] };
  });
  const across = (a: number, b: number) => pop[a & b] + pop[(a >> 1) & b] + pop[(b >> 1) & a];
  const edges = new Uint8Array(n * n);
  for (let x = 0; x < n; x++) {
    if ((x & 31) === 0 && stop()) return false;
    for (let y = 0; y < n; y++) {
      const u = rows[x], v = rows[y];
      edges[x * n + y] = v.within + across(u.a, v.b) + across(u.b, v.a);
    }
  }

  // best[k][x, allowed] 是当前行为 x 时，再接 k 行至多增加的边数。
  // 连续两行同列三格均满，则下一行对应三格不可再满，否则中心株受阻。
  // 首末行靠外沿天然有空位。先按相邻两行共同满列分组，再取允许集合的子集最大值。
  const masks = 1 << (w - 2);
  const all = masks - 1;
  const best = Array.from({ length: h }, () => new Uint16Array(n * masks));
  for (let k = 1; k < h; k++) {
    const cur = best[k], prev = best[k - 1];
    for (let x = 0; x < n; x++) {
      if ((x & 31) === 0 && stop()) return false;
      const base = x * masks;
      for (let y = 0; y < n; y++) {
        const joint = rows[x].full & rows[y].full;
        const value = edges[x * n + y] + prev[y * masks + (all ^ joint)];
        if (value > cur[base + joint]) cur[base + joint] = value;
      }
      for (let bit = 1; bit < masks; bit <<= 1) {
        for (let s = 0; s < masks; s++) {
          if (s & bit) cur[base + s] = Math.max(cur[base + s], cur[base + s - bit]);
        }
      }
    }
  }

  // 只回溯判定足够的骨架。按行分支数或叶子整盘评分面积扣减额度，避免低门槛拖慢普通求解。
  const required = minChecks.reduce((a, b) => a + b, 0);
  const grid = new Int8Array(w * h);
  let work = 500_000;
  function excluded(k: number, x: number, allowed: number, pairs: number): boolean {
    work -= k ? n : grid.length;
    if (work < 0 || stop()) return false;
    if (!k) return fastEvaluateMultiGrid(grid, ctx).expectedYield + 1e-8 < minimumYield;
    for (let y = 0; y < n; y++) {
      const joint = rows[x].full & rows[y].full;
      if (joint & ~allowed) continue;
      const next = all ^ joint;
      const count = pairs + edges[x * n + y];
      if (2 * (count + best[k - 1][y * masks + next]) < required) continue;
      grid.set(rows[y].cells, (h - k) * w);
      if (!excluded(k - 1, y, next, count)) return false;
    }
    return true;
  }
  // 虚拟的空行 0 使首行只计行内边。
  return excluded(h, 0, all, 0) && !stop();
}
