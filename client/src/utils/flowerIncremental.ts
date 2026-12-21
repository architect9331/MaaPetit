import {
  SPAWN_COUNT,
  packedSlotProbability,
  scanPaddedFlower,
  type CandidateScore,
  type FastMultiEvalContext,
} from './flowerHybrid';

function span(counts: Int32Array): number {
  let first = 0;
  let end = counts.length;
  while (first < end && !counts[first]) first++;
  while (end > first && !counts[end - 1]) end--;
  return end - first;
}

/**
 * 大田的单步试探。调用方修改 grid 后传入全部变动下标，下一次 evaluate 默认接受上一次结果。
 * 拒绝时调用方还原 grid 并调用 rollback。内部独立保留带外沿的画布，允许穿插全盘复核。
 * 有关键色下限时才传入 expectedByTarget 数组，按全盘评分相同的目标顺序更新及回滚。
 */
export function createIncrementalScorer(grid: Int8Array, ctx: FastMultiEvalContext, expectedByTarget?: number[]) {
  const { rows, cols, padCols, neighborOffsets, rankCount, slots, targetCount } = ctx;
  const size = (rows + 2) * padCols;
  const paddedGrid = new Int8Array(size).fill(ctx.openGrass ? 0 : -1);
  const local = { ...ctx, paddedGrid };
  const centers = Int32Array.from(grid, (_, i) => (Math.floor(i / cols) + 1) * padCols + i % cols + 1);
  const rowCounts = new Int32Array(rows);
  const colCounts = new Int32Array(cols);
  const counts = new Int32Array(ctx.stride);
  const checksByTarget = new Array<number>(targetCount).fill(0);
  const previousChecks = checksByTarget.slice();
  const previousExpected = checksByTarget.slice();
  if (expectedByTarget) expectedByTarget.length = targetCount;
  let planted = 0;
  let blocked = 0;
  let isolated = 0;
  let score: CandidateScore;

  function replace(i: number, value: number) {
    const was = paddedGrid[centers[i]];
    if (was > 0) counts[was]--;
    if (value > 0) counts[value]++;
    const delta = Number(value > 0) - Number(was > 0);
    planted += delta;
    rowCounts[Math.floor(i / cols)] += delta;
    colCounts[i % cols] += delta;
    paddedGrid[centers[i]] = value;
  }

  // 每个落点保留所有发起株按出苗度数分组的整数计数。只撤销受影响的发起株，
  // 共享落点上其他株的贡献自然保留。新旧掩码的并集只重算一次竞争概率。
  const total = new Uint32Array(size);
  const target = new Uint32Array(size);
  const oldTotal = new Uint32Array(size);
  const oldTarget = new Uint32Array(size);
  const byColor = expectedByTarget && targetCount > 1 ? new Uint32Array(size * targetCount) : undefined;
  const oldByColor = byColor?.slice();
  const touched = new Int32Array(size);
  const dirtySlot = new Uint8Array(size);
  let touchedCount = 0;

  function contribute(p: number, sign: number) {
    if (paddedGrid[p] <= 0) return;
    const { mask, targets, others, neighbors } = scanPaddedFlower(local, p, targetCount > 1);
    if (!neighbors) isolated += sign;
    if (!mask) {
      blocked += sign;
      return;
    }
    if (!targets && !others) return;
    score.targetJudgments += sign * targets;
    score.byproductJudgments += sign * others;
    if (targetCount === 1) checksByTarget[0] += sign * targets;
    else {
      for (let k = 0; k < targets; k++) {
        checksByTarget[local.neighborTargets[k]] += sign;
        if (score.checksByRank) score.checksByRank[local.neighborRanks[k]] += sign;
      }
    }
    const unit = sign << ((SPAWN_COUNT[mask] - 1) * 6);
    for (let bits = mask; bits; bits &= bits - 1) {
      const slot = p + neighborOffsets[31 - Math.clz32(bits & -bits)];
      if (!dirtySlot[slot]) {
        dirtySlot[slot] = 1;
        touched[touchedCount++] = slot;
        oldTotal[slot] = total[slot];
        oldTarget[slot] = target[slot];
        if (byColor && oldByColor) {
          const start = slot * targetCount;
          for (let t = start; t < start + targetCount; t++) oldByColor[t] = byColor[t];
        }
      }
      total[slot] += (targets + others) * unit;
      target[slot] += targets * unit;
      if (byColor) {
        for (let k = 0; k < targets; k++) byColor[slot * targetCount + local.neighborTargets[k]] += unit;
      }
    }
  }

  function finish() {
    let delta = 0;
    for (let k = 0; k < touchedCount; k++) {
      const s = touched[k];
      dirtySlot[s] = 0;
      // 交换两种目标色时，落点的总目标数可能不变，但各色胜出概率仍会改变。
      if (byColor && oldByColor && expectedByTarget) {
        for (let t = 0; t < targetCount; t++) {
          const i = s * targetCount + t;
          if (total[s] === oldTotal[s] && byColor[i] === oldByColor[i]) continue;
          expectedByTarget[t] += packedSlotProbability(slots, total[s], byColor[i]) -
            packedSlotProbability(slots, oldTotal[s], oldByColor[i]);
        }
      }
      if (total[s] === oldTotal[s] && target[s] === oldTarget[s]) continue;
      if (target[s]) delta += packedSlotProbability(slots, total[s], target[s]);
      if (oldTarget[s]) delta -= packedSlotProbability(slots, oldTotal[s], oldTarget[s]);
    }
    score.expectedYield = score.targetJudgments ? score.expectedYield + delta : 0;
    if (expectedByTarget) {
      if (targetCount === 1) expectedByTarget[0] = score.expectedYield;
      else {
        for (let t = 0; t < targetCount; t++) if (!checksByTarget[t]) expectedByTarget[t] = 0;
      }
    }
    score.planted = planted;
    const height = span(rowCounts);
    const width = span(colCounts);
    score.bboxArea = height * width;
    score.bboxPerim = height + width;
    return score;
  }

  function rebuild() {
    total.fill(0);
    target.fill(0);
    byColor?.fill(0);
    checksByTarget.fill(0);
    expectedByTarget?.fill(0);
    touchedCount = blocked = isolated = 0;
    score = {
      targetJudgments: 0, byproductJudgments: 0, expectedYield: 0,
      checksByRank: rankCount > 1 ? new Array<number>(rankCount).fill(0) : undefined,
      planted, bboxArea: 0, bboxPerim: 0,
    };
    for (const p of centers) contribute(p, 1);
    return finish();
  }

  for (let i = 0; i < grid.length; i++) replace(i, grid[i]);
  rebuild();

  const moved = new Int32Array(grid.length);
  const oldValue = new Int8Array(grid.length);
  const affected = new Int32Array(size);
  const marked = new Uint8Array(size);
  let movedCount = 0;
  let affectedCount = 0;
  let previous: CandidateScore | undefined;
  let previousBlocked = 0;
  let previousIsolated = 0;
  let full = false;

  function mark(p: number) {
    if (marked[p]) return;
    marked[p] = 1;
    affected[affectedCount++] = p;
  }

  function evaluate(changed: readonly number[]): CandidateScore {
    previous = score;
    previousBlocked = blocked;
    previousIsolated = isolated;
    for (let k = 0; k < targetCount; k++) {
      previousChecks[k] = checksByTarget[k];
      if (expectedByTarget) previousExpected[k] = expectedByTarget[k];
    }
    movedCount = affectedCount = touchedCount = 0;
    for (const i of changed) {
      const p = centers[i];
      if (grid[i] === paddedGrid[p] || marked[p] === 2) continue;
      moved[movedCount++] = i;
      oldValue[i] = paddedGrid[p];
      mark(p);
      marked[p] = 2; // 重复下标只移动一次，先作为邻株标记的格子仍可移动。
      for (let k = 0; k < 8; k++) mark(p + neighborOffsets[k]);
    }
    // 影响范围过半时，重建一次比对新旧发起株各扫描一遍更省。
    full = affectedCount * 2 >= grid.length;
    if (!full) score = { ...score, checksByRank: score.checksByRank?.slice() };
    for (let k = 0; k < affectedCount; k++) {
      const p = affected[k];
      marked[p] = 0;
      if (!full) contribute(p, -1);
    }
    for (let k = 0; k < movedCount; k++) replace(moved[k], grid[moved[k]]);
    if (full) return rebuild();
    for (let k = 0; k < affectedCount; k++) contribute(affected[k], 1);
    return finish();
  }

  function rollback() {
    if (!previous) return;
    for (let k = 0; k < movedCount; k++) replace(moved[k], oldValue[moved[k]]);
    if (full) rebuild();
    else {
      for (let k = 0; k < touchedCount; k++) {
        const s = touched[k];
        total[s] = oldTotal[s];
        target[s] = oldTarget[s];
        if (byColor && oldByColor) {
          const start = s * targetCount;
          for (let t = start; t < start + targetCount; t++) byColor[t] = oldByColor[t];
        }
      }
    }
    // 恢复精确快照，避免往复试探累积浮点误差。
    score = previous;
    previous = undefined;
    blocked = previousBlocked;
    isolated = previousIsolated;
    for (let k = 0; k < targetCount; k++) {
      checksByTarget[k] = previousChecks[k];
      if (expectedByTarget) expectedByTarget[k] = previousExpected[k];
    }
  }

  return {
    evaluate, rollback,
    get blocked() { return blocked; },
    get isolated() { return isolated; },
    get counts() { return counts; },
    get checksByTarget() { return checksByTarget; },
  };
}
