/**
 * 花卉杂交次日目标产量概率分布引擎（保留同一次判定的互斥关系）。
 *
 * 模型定义：
 * - 每株未受阻的活跃花株拥有 d ∈ {1..4} 个有效出苗空位，发起若干次目标判定与副产物判定。
 * - 每次判定以概率 p = effectiveRate 触发，一旦触发仅随机落到该花株 d 个有效空位中的恰好 1 个
 *   （各空位命中概率均为 p / d，且同一次判定在各空位之间严格互斥，最多产出 1 株）。
 * - 若同一空位同时被多次判定命中（记目标命中 kT 次、副产物命中 kB 次），该空位最终最多生长 1 株新花，
 *   按各命中来源等概率竞争（目标胜出概率为 kT / (kT + kB)）。
 *
 * 求解策略：
 * 1. 按空位解析计算每个空位与每个目标花色的精确期望产出（对任意规模花田均无抽样误差）。
 * 2. 剔除不涉及目标判定的空位，将（相关花株、目标可达空位）二分图拆分为互不干扰的连通分量。
 * 3. 对每个连通分量优先执行精确前沿动态规划（Frontier DP）；超出精确状态预算时，
 *    回退至固定随机种子的确定性蒙特卡洛抽样，并用对数空间指数倾斜（Exponential Tilting）
 *    将分量均值对齐至精确期望，确保分布期望、展示期望与总和为 1 的数学不变量严格成立。
 */

export type YieldEstimationMethod = 'exact' | 'monte_carlo';

export interface YieldPlantInput {
  /** 本株有效出苗空位的去重编号（长度 1..4）。 */
  slots: number[];
  /** 本株各目标花色的判定次数（targetIdx 对应 targetMetas 下标）。 */
  targetChecks: Array<{ targetIdx: number; count: number }>;
  /** 本株目标判定总数。 */
  totalTargetChecks: number;
  /** 本株副产物判定总数。 */
  byproductChecks: number;
}

export interface YieldDistributionResult {
  expectedTargetYield: number;
  atLeastOneProb: number;
  maxPossibleYield: number;
  activeTargetSpawnSlots: number;
  estimationMethod: YieldEstimationMethod;
  sampleCount?: number;
  pmf: number[];
  perTargetExpected: number[];
}

export interface YieldDistributionOptions {
  /** 确定性蒙特卡洛抽样种子（仅在大阵型回退抽样时使用）。 */
  seed?: number;
  /** 确定性蒙特卡洛抽样次数（默认 4096）。 */
  sampleCount?: number;
}

export const DEFAULT_YIELD_SEED = 0x517cc1b7;
export const DEFAULT_YIELD_SAMPLE_COUNT = 4096;

const EXACT_PURE_MAX_FRONTIER = 11;
const EXACT_PURE_WORK_LIMIT = 400_000;
const EXACT_MIXED_STATE_LIMIT = 4096;

/** 确定性 xorshift32 伪随机数生成器。 */
function createSeededRng(seed: number): () => number {
  let state = (seed | 0) || 0x6d2b79f5;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4294967296;
  };
}

/** 计算给定各度（d=1..4）伯努利试验次数时的精确泊松二项分布 PMF。 */
function poissonBinomialByDegree(
  counts: ArrayLike<number>,
  p: number,
  scratch?: Float64Array,
): { dp: Float64Array; len: number } {
  let total = 0;
  for (let d = 1; d <= 4; d++) total += counts[d];
  const dp = scratch && scratch.length >= total + 1 ? scratch : new Float64Array(total + 1);
  dp[0] = 1;
  let len = 1;
  for (let d = 1; d <= 4; d++) {
    const n = counts[d];
    if (n <= 0) continue;
    const q = Math.min(1, p / d);
    const oneMinus = 1 - q;
    for (let rep = 0; rep < n; rep++) {
      dp[len] = dp[len - 1] * q;
      for (let k = len - 1; k >= 1; k--) {
        dp[k] = dp[k] * oneMinus + dp[k - 1] * q;
      }
      dp[0] *= oneMinus;
      len++;
    }
  }
  return { dp, len };
}

/** 同度数的判定均未命中指定空位的概率。构建查表时保持与直接计算一致的运算次序。 */
export function slotMissProbability(p: number, degree: number, count: number): number {
  if (!count) return 1;
  const base = 1 - Math.min(1, p / degree);
  return count === 1 ? base : count === 2 ? base * base : Math.pow(base, count);
}

/**
 * 计算单个出苗空位在按度分组的目标判定次数 `targetByDeg[1..4]` 与总判定次数 `totalByDeg[1..4]`
 * 下的精确目标胜出概率 `E[kT / (kT + kB)]`（零对象分配，供 fastEvaluate 与精确分布共用）。
 */
export function computeExactSlotTargetProb(
  totalByDeg: ArrayLike<number>,
  targetByDeg: ArrayLike<number>,
  p: number,
  dpScratch?: Float64Array,
  reducedScratch?: Int32Array,
): number {
  let sumTot = 0;
  let sumTgt = 0;
  for (let d = 1; d <= 4; d++) {
    sumTot += totalByDeg[d];
    sumTgt += targetByDeg[d];
  }
  if (sumTgt <= 0 || sumTot <= 0 || p <= 0) return 0;

  // 纯目标快路径：1 - Π(1 - p/d)^n_d
  if (sumTgt === sumTot) {
    let noHit = 1;
    for (let d = 1; d <= 4; d++) {
      noHit *= slotMissProbability(p, d, totalByDeg[d]);
    }
    return Math.max(0, Math.min(1, 1 - noHit));
  }

  // 目标与副产物竞争精确解析解：Σ_{d} targetByDeg[d] * (p/d) * E[1 / (1 + Z_{-c})]
  const reduced = reducedScratch && reducedScratch.length >= 5 ? reducedScratch : new Int32Array(5);
  let slotProb = 0;
  for (let d = 1; d <= 4; d++) {
    const td = targetByDeg[d];
    if (td <= 0) continue;
    for (let k = 1; k <= 4; k++) reduced[k] = totalByDeg[k];
    reduced[d]--;
    const { dp: dpOther, len } = poissonBinomialByDegree(reduced, p, dpScratch);
    let invExp = 0;
    for (let k = 0; k < len; k++) {
      invExp += dpOther[k] / (k + 1);
    }
    slotProb += td * Math.min(1, p / d) * invExp;
  }
  return Math.max(0, Math.min(1, slotProb));
}

/** 计算单株花对 d 个空位发起 J 次独立互斥判定后，命中空位子集掩码的精确分布（长度 2^d <= 16）。 */
function buildLocalSubsetPmf(degree: number, checks: number, p: number): Float64Array {
  const size = 1 << degree;
  let cur = new Float64Array(size);
  let next = new Float64Array(size);
  cur[0] = 1;
  const stay = 1 - p;
  const hitEach = p / degree;
  for (let rep = 0; rep < checks; rep++) {
    next.fill(0);
    for (let mask = 0; mask < size; mask++) {
      const prob = cur[mask];
      if (prob === 0) continue;
      next[mask] += prob * stay;
      for (let bit = 0; bit < degree; bit++) {
        next[mask | (1 << bit)] += prob * hitEach;
      }
    }
    const tmp = cur;
    cur = next;
    next = tmp;
  }
  return cur;
}

/** 构造 Binomial(n, p) 的累积分布表（n <= 8），供蒙特卡洛单次 O(1) 抽样。 */
function buildBinomialCdf(n: number, p: number): Float64Array {
  const cdf = new Float64Array(n + 1);
  if (n <= 0 || p <= 0) {
    cdf.fill(1);
    return cdf;
  }
  if (p >= 1) {
    cdf[n] = 1;
    return cdf;
  }
  const pmf = new Float64Array(n + 1);
  pmf[0] = 1;
  const oneMinus = 1 - p;
  for (let i = 1; i <= n; i++) {
    for (let k = i; k >= 1; k--) {
      pmf[k] = pmf[k] * oneMinus + pmf[k - 1] * p;
    }
    pmf[0] *= oneMinus;
  }
  let acc = 0;
  for (let k = 0; k <= n; k++) {
    acc += pmf[k];
    cdf[k] = k === n ? 1 : Math.min(1, acc);
  }
  return cdf;
}

function sampleBinomial(cdf: Float64Array, u: number): number {
  for (let k = 0; k < cdf.length - 1; k++) {
    if (u < cdf[k]) return k;
  }
  return cdf.length - 1;
}

function popcount32(x: number): number {
  let n = x;
  let c = 0;
  while (n !== 0) {
    n &= n - 1;
    c++;
  }
  return c;
}

function convolvePmf(a: Float64Array, b: Float64Array): Float64Array {
  const out = new Float64Array(a.length + b.length - 1);
  for (let i = 0; i < a.length; i++) {
    const ai = a[i];
    if (ai === 0) continue;
    for (let j = 0; j < b.length; j++) {
      const bj = b[j];
      if (bj === 0) continue;
      out[i + j] += ai * bj;
    }
  }
  return out;
}

function normalizePmf(pmf: Float64Array): Float64Array {
  let sum = 0;
  for (let i = 0; i < pmf.length; i++) {
    if (pmf[i] < 0) pmf[i] = 0;
    sum += pmf[i];
  }
  if (sum > 0 && Math.abs(sum - 1) > 1e-15) {
    for (let i = 0; i < pmf.length; i++) pmf[i] /= sum;
  } else if (sum === 0 && pmf.length > 0) {
    pmf[0] = 1;
  }
  return pmf;
}

/**
 * 对数空间指数倾斜（Exponential Tilting）：在观测支撑集 `[minK, maxK]` 严格包含 `targetMean` 时，
 * 将抽样分布均值对齐到解析期望 `targetMean`，不人为向未观测到的极端端点注水。
 */
function tiltPmfToMean(pmf: Float64Array, targetMean: number): Float64Array {
  const n = pmf.length;
  if (n <= 1) return Float64Array.from([1]);
  let minK = -1;
  let maxK = -1;
  let curMean = 0;
  for (let k = 0; k < n; k++) {
    if (pmf[k] > 0) {
      if (minK === -1) minK = k;
      maxK = k;
      curMean += k * pmf[k];
    }
  }
  if (Math.abs(curMean - targetMean) <= 1e-11) return normalizePmf(Float64Array.from(pmf));

  const work = Float64Array.from(pmf);
  // 若抽样支撑集坍缩或未覆盖 targetMean，仅向紧邻 targetMean 的整数格 floor/ceil 补充微小先验权重，
  // 绝不向远离均值的高产量端点（如 n-1）注水，避免在低有效率稀有事件下扭曲分布形状。
  if (targetMean <= minK || targetMean >= maxK) {
    const loIdx = Math.max(0, Math.min(n - 1, Math.floor(targetMean)));
    const hiIdx = Math.max(0, Math.min(n - 1, Math.ceil(targetMean)));
    if (loIdx === hiIdx) {
      const out = new Float64Array(n);
      out[loIdx] = 1;
      return out;
    }
    if (work[loIdx] <= 0) work[loIdx] = 1e-6;
    if (work[hiIdx] <= 0) work[hiIdx] = 1e-6;
    minK = Math.min(minK === -1 ? loIdx : minK, loIdx);
    maxK = Math.max(maxK === -1 ? hiIdx : maxK, hiIdx);
  }

  const evalMean = (theta: number): number => {
    let maxLog = -Infinity;
    for (let k = minK; k <= maxK; k++) {
      if (work[k] <= 0) continue;
      const v = Math.log(work[k]) + theta * k;
      if (v > maxLog) maxLog = v;
    }
    let sumW = 0;
    let sumKW = 0;
    for (let k = minK; k <= maxK; k++) {
      if (work[k] <= 0) continue;
      const w = Math.exp(Math.log(work[k]) + theta * k - maxLog);
      sumW += w;
      sumKW += k * w;
    }
    return sumKW / sumW;
  };

  let lo = -1;
  let hi = 1;
  while (evalMean(lo) > targetMean && lo > -60) lo *= 2;
  while (evalMean(hi) < targetMean && hi < 60) hi *= 2;

  for (let iter = 0; iter < 60; iter++) {
    const mid = 0.5 * (lo + hi);
    const m = evalMean(mid);
    if (Math.abs(m - targetMean) <= 1e-12) {
      lo = hi = mid;
      break;
    }
    if (m < targetMean) lo = mid;
    else hi = mid;
  }

  const theta = 0.5 * (lo + hi);
  let maxLog = -Infinity;
  for (let k = minK; k <= maxK; k++) {
    if (work[k] <= 0) continue;
    const v = Math.log(work[k]) + theta * k;
    if (v > maxLog) maxLog = v;
  }
  const out = new Float64Array(n);
  let sumW = 0;
  for (let k = minK; k <= maxK; k++) {
    if (work[k] <= 0) continue;
    const w = Math.exp(Math.log(work[k]) + theta * k - maxLog);
    out[k] = w;
    sumW += w;
  }
  for (let k = minK; k <= maxK; k++) out[k] /= sumW;
  return out;
}

/**
 * 极低期望（稀疏稀有事件）时的确定性二项/泊松兜底：
 * 当固定样本数下期望命中次数极低（如 E[X] * sampleCount < 20，普通抽样几乎全 0），
 * 对纯目标分量可直接由精确 P(0) = (1 - p)^totalTargetChecks 与精确期望构造二阶矩一致的局部 PMF，
 * 避免朴素抽样出现 0 命中或极端扭曲。
 */
function buildRareEventFallbackPmf(
  plants: ReadonlyArray<ComponentPlant>,
  maxYield: number,
  p: number,
  exactMean: number,
  hasByproduct: boolean,
): Float64Array | null {
  if (hasByproduct || maxYield <= 0) return null;
  let totalTargetChecks = 0;
  for (const pl of plants) totalTargetChecks += pl.targetChecks;
  if (totalTargetChecks <= 0) return null;
  const p0 = Math.pow(1 - p, totalTargetChecks);
  const pAtLeast1 = Math.max(0, Math.min(1, 1 - p0));
  if (pAtLeast1 <= 0) {
    const out = new Float64Array(maxYield + 1);
    out[0] = 1;
    return out;
  }
  // 仅当条件期望 E[X | X >= 1] 接近 1（稀有事件区域，碰撞概率极小）时使用泊松零截断分布并对齐精确均值
  const condMean = exactMean / pAtLeast1;
  if (condMean > 1.25 || maxYield < 1) return null;

  const out = new Float64Array(maxYield + 1);
  out[0] = p0;
  if (maxYield === 1 || condMean <= 1 + 1e-12) {
    out[1] = pAtLeast1;
    out[0] = Math.max(0, 1 - out[1]);
    return normalizePmf(out);
  }
  // 解零截断泊松均值 λ / (1 - e^{-λ}) = condMean，将条件质量分布到 k = 1..maxYield
  let lo = 1e-9;
  let hi = Math.max(2, condMean * 2);
  for (let iter = 0; iter < 50; iter++) {
    const mid = 0.5 * (lo + hi);
    const val = mid / (1 - Math.exp(-mid));
    if (val < condMean) lo = mid;
    else hi = mid;
  }
  const lambda = 0.5 * (lo + hi);
  const condWeights = new Float64Array(maxYield + 1);
  let term = Math.exp(-lambda) * lambda; // k = 1
  let sumCond = 0;
  for (let k = 1; k <= maxYield; k++) {
    condWeights[k] = term;
    sumCond += term;
    term = (term * lambda) / (k + 1);
    if (term < 1e-15 * sumCond) break;
  }
  if (sumCond <= 0) {
    out[1] = pAtLeast1;
    out[0] = Math.max(0, 1 - out[1]);
    return normalizePmf(out);
  }
  for (let k = 1; k <= maxYield; k++) {
    out[k] = pAtLeast1 * (condWeights[k] / sumCond);
  }
  return alignPositiveYield(out, p0, exactMean);
}

// 只校准 X > 0 的条件分布。切片后下标对应 X - 1，零产量的解析概率始终不参与倾斜。
function alignPositiveYield(weights: Float64Array, p0: number, mean: number): Float64Array {
  const positive = 1 - p0;
  const out = new Float64Array(weights.length);
  out[0] = p0;
  if (positive <= 0) return out;
  const tail = weights.slice(1);
  if (!tail.some(w => w > 0)) tail[0] = 1;
  const conditional = tiltPmfToMean(normalizePmf(tail), Math.max(0, mean / positive - 1));
  for (let i = 0; i < conditional.length; i++) out[i + 1] = positive * conditional[i];
  return out;
}

interface ComponentPlant {
  /** 在当前连通分量内的目标可达空位局部编号（不含被裁剪的纯副产物空位）。 */
  localSlots: number[];
  /** 原花株的有效空位总数 d（1..4）。 */
  degree: number;
  targetChecks: number;
  byproductChecks: number;
}

/** 贪心最小前沿排序，使 Frontier DP 的活跃空位数尽可能小。 */
function orderPlantsForFrontier(plants: ComponentPlant[], slotCount: number): ComponentPlant[] {
  const n = plants.length;
  if (n <= 2) return plants.slice();
  const remDegree = new Int32Array(slotCount);
  for (const p of plants) {
    for (const s of p.localSlots) remDegree[s]++;
  }

  const used = new Uint8Array(n);
  const active = new Uint8Array(slotCount);
  let activeCount = 0;
  const ordered: ComponentPlant[] = [];

  for (let step = 0; step < n; step++) {
    let bestIdx = -1;
    let bestPeak = Infinity;
    let bestNext = Infinity;
    let bestNew = Infinity;

    for (let i = 0; i < n; i++) {
      if (used[i]) continue;
      const p = plants[i];
      let added = 0;
      let retired = 0;
      for (const s of p.localSlots) {
        if (!active[s]) added++;
        if (remDegree[s] === 1) retired++;
      }
      const peak = activeCount + added;
      const next = peak - retired;
      if (
        peak < bestPeak ||
        (peak === bestPeak && (next < bestNext || (next === bestNext && added < bestNew)))
      ) {
        bestPeak = peak;
        bestNext = next;
        bestNew = added;
        bestIdx = i;
      }
    }

    used[bestIdx] = 1;
    const chosen = plants[bestIdx];
    ordered.push(chosen);
    for (const s of chosen.localSlots) {
      if (!active[s]) {
        active[s] = 1;
        activeCount++;
      }
      remDegree[s]--;
      if (remDegree[s] === 0 && active[s]) {
        active[s] = 0;
        activeCount--;
      }
    }
  }
  return ordered;
}

/** 纯目标连通分量的精确前沿位掩码 DP。超出精确预算时返回 null。 */
function solvePureComponentExact(
  plants: ComponentPlant[],
  slotCount: number,
  maxYield: number,
  p: number,
): Float64Array | null {
  const ordered = orderPlantsForFrontier(plants, slotCount);
  const lastUse = new Int32Array(slotCount).fill(-1);
  for (let i = 0; i < ordered.length; i++) {
    for (const s of ordered[i].localSlots) lastUse[s] = i;
  }

  // 预先模拟前沿大小与计算量，超出预算立即回退，避免浪费分配
  let simFrontier: number[] = [];
  let simFinalized = 0;
  let estWork = 0;
  for (let i = 0; i < ordered.length; i++) {
    const plant = ordered[i];
    const expanded = simFrontier.slice();
    for (const s of plant.localSlots) {
      if (!expanded.includes(s)) expanded.push(s);
    }
    if (expanded.length > EXACT_PURE_MAX_FRONTIER) return null;
    const statesBefore = (1 << simFrontier.length) * (Math.min(simFinalized, maxYield) + 1);
    estWork += statesBefore * (1 << plant.localSlots.length);
    if (estWork > EXACT_PURE_WORK_LIMIT) return null;
    const nextFrontier: number[] = [];
    for (const s of expanded) {
      if (lastUse[s] > i) nextFrontier.push(s);
      else simFinalized++;
    }
    simFrontier = nextFrontier;
  }

  let frontier: number[] = [];
  let curMaxK = 0;
  let dp = new Float64Array(1);
  dp[0] = 1;

  for (let i = 0; i < ordered.length; i++) {
    const plant = ordered[i];
    const expanded = frontier.slice();
    const plantBitInExpanded: number[] = [];
    for (const s of plant.localSlots) {
      let pos = expanded.indexOf(s);
      if (pos === -1) {
        pos = expanded.length;
        expanded.push(s);
      }
      plantBitInExpanded.push(1 << pos);
    }

    const localSize = 1 << plant.localSlots.length;
    const localPmf = buildLocalSubsetPmf(plant.degree, plant.targetChecks, p);
    const localToExpanded = new Int32Array(localSize);
    for (let sm = 1; sm < localSize; sm++) {
      let em = 0;
      for (let b = 0; b < plant.localSlots.length; b++) {
        if ((sm & (1 << b)) !== 0) em |= plantBitInExpanded[b];
      }
      localToExpanded[sm] = em;
    }

    const nextFrontier: number[] = [];
    const keepBits: number[] = [];
    let retireMask = 0;
    let retiringCount = 0;
    for (let pos = 0; pos < expanded.length; pos++) {
      const s = expanded[pos];
      if (lastUse[s] > i) {
        keepBits.push(pos);
        nextFrontier.push(s);
      } else {
        retireMask |= 1 << pos;
        retiringCount++;
      }
    }

    const expSize = 1 << expanded.length;
    const compressMask = new Int32Array(expSize);
    const gainedCount = new Uint8Array(expSize);
    for (let em = 0; em < expSize; em++) {
      gainedCount[em] = popcount32(em & retireMask);
      let nm = 0;
      for (let j = 0; j < keepBits.length; j++) {
        if ((em & (1 << keepBits[j])) !== 0) nm |= 1 << j;
      }
      compressMask[em] = nm;
    }

    const oldStride = curMaxK + 1;
    const nextMaxK = Math.min(maxYield, curMaxK + retiringCount);
    const nextStride = nextMaxK + 1;
    const nextDp = new Float64Array((1 << nextFrontier.length) * nextStride);
    const oldMaskCount = 1 << frontier.length;

    for (let om = 0; om < oldMaskCount; om++) {
      const baseOff = om * oldStride;
      for (let k = 0; k <= curMaxK; k++) {
        const prob = dp[baseOff + k];
        if (prob === 0) continue;
        for (let sm = 0; sm < localSize; sm++) {
          const lp = localPmf[sm];
          if (lp === 0) continue;
          const em = om | localToExpanded[sm];
          const nm = compressMask[em];
          const nk = k + gainedCount[em];
          nextDp[nm * nextStride + nk] += prob * lp;
        }
      }
    }

    frontier = nextFrontier;
    curMaxK = nextMaxK;
    dp = nextDp;
  }

  const out = new Float64Array(maxYield + 1);
  for (let k = 0; k < Math.min(out.length, dp.length); k++) out[k] = dp[k];
  return normalizePmf(out);
}

/** 含副产物竞争连通分量的精确前沿计数 DP。状态数超限时返回 null 并回退至蒙特卡洛。 */
function solveMixedComponentExact(
  plants: ComponentPlant[],
  slotCount: number,
  maxYield: number,
  p: number,
): Float64Array | null {
  const ordered = orderPlantsForFrontier(plants, slotCount);
  const slotHasByproduct = new Uint8Array(slotCount);
  const lastUse = new Int32Array(slotCount).fill(-1);
  for (let i = 0; i < ordered.length; i++) {
    const plant = ordered[i];
    for (const s of plant.localSlots) {
      lastUse[s] = i;
      if (plant.byproductChecks > 0) slotHasByproduct[s] = 1;
    }
  }

  let frontier: number[] = [];
  let states = new Map<string, number>([['0|', 1]]);

  const decodeState = (key: string): { k: number; vals: number[] } => {
    const sep = key.indexOf('|');
    const k = Number(key.slice(0, sep));
    const rest = key.slice(sep + 1);
    const vals = rest.length === 0 ? [] : rest.split(',').map(Number);
    return { k, vals };
  };
  const encodeState = (k: number, vals: number[]): string =>
    vals.length === 0 ? `${k}|` : `${k}|${vals.join(',')}`;

  for (let i = 0; i < ordered.length; i++) {
    const plant = ordered[i];
    const expanded = frontier.slice();
    const slotPosInExpanded: number[] = [];
    for (const s of plant.localSlots) {
      let pos = expanded.indexOf(s);
      if (pos === -1) {
        pos = expanded.length;
        expanded.push(s);
      }
      slotPosInExpanded.push(pos);
    }

    const oldLen = frontier.length;
    const newLen = expanded.length;
    const addedSlots = newLen - oldLen;

    // 扩展状态数组以容纳新打开的前沿空位（纯目标位存 0/1；混合位存 kT * 256 + kB）
    if (addedSlots > 0) {
      const expandedStates = new Map<string, number>();
      const suffix = addedSlots === 1 ? '0' : new Array<number>(addedSlots).fill(0).join(',');
      for (const [key, prob] of states) {
        const nextKey = oldLen === 0 ? `${key}${suffix}` : `${key},${suffix}`;
        expandedStates.set(nextKey, prob);
      }
      states = expandedStates;
    }

    const hitProb = p / plant.degree;
    const unmodeledSlots = plant.degree - plant.localSlots.length;

    // 依次处理本株的目标判定
    for (let rep = 0; rep < plant.targetChecks; rep++) {
      const nextStates = new Map<string, number>();
      const stayProb = 1 - p + unmodeledSlots * hitProb;
      for (const [key, prob] of states) {
        if (prob === 0) continue;
        if (stayProb > 0) {
          nextStates.set(key, (nextStates.get(key) ?? 0) + prob * stayProb);
        }
        if (hitProb > 0) {
          const { k, vals } = decodeState(key);
          for (let j = 0; j < plant.localSlots.length; j++) {
            const s = plant.localSlots[j];
            const pos = slotPosInExpanded[j];
            const prevVal = vals[pos];
            if (slotHasByproduct[s]) {
              vals[pos] = prevVal + 256; // kT += 1
            } else {
              vals[pos] = 1;
            }
            const nk = encodeState(k, vals);
            nextStates.set(nk, (nextStates.get(nk) ?? 0) + prob * hitProb);
            vals[pos] = prevVal;
          }
        }
      }
      if (nextStates.size > EXACT_MIXED_STATE_LIMIT) return null;
      states = nextStates;
    }

    // 依次处理本株的副产物判定
    for (let rep = 0; rep < plant.byproductChecks; rep++) {
      const nextStates = new Map<string, number>();
      const stayProb = 1 - p + unmodeledSlots * hitProb;
      for (const [key, prob] of states) {
        if (prob === 0) continue;
        if (stayProb > 0) {
          nextStates.set(key, (nextStates.get(key) ?? 0) + prob * stayProb);
        }
        if (hitProb > 0) {
          const { k, vals } = decodeState(key);
          for (let j = 0; j < plant.localSlots.length; j++) {
            const pos = slotPosInExpanded[j];
            const prevVal = vals[pos];
            vals[pos] = prevVal + 1; // kB += 1
            const nk = encodeState(k, vals);
            nextStates.set(nk, (nextStates.get(nk) ?? 0) + prob * hitProb);
            vals[pos] = prevVal;
          }
        }
      }
      if (nextStates.size > EXACT_MIXED_STATE_LIMIT) return null;
      states = nextStates;
    }

    // 结算所有不再被后续花株访问的前沿空位
    const nextFrontier: number[] = [];
    const keepPos: number[] = [];
    const retirePos: number[] = [];
    for (let pos = 0; pos < expanded.length; pos++) {
      if (lastUse[expanded[pos]] > i) {
        nextFrontier.push(expanded[pos]);
        keepPos.push(pos);
      } else {
        retirePos.push(pos);
      }
    }

    if (retirePos.length > 0) {
      const retiredStates = new Map<string, number>();
      for (const [key, prob] of states) {
        if (prob === 0) continue;
        const { k, vals } = decodeState(key);
        const keptVals = keepPos.map((pos) => vals[pos]);

        // 对本次结算的多个空位做微型分布卷积
        let deltaProbs = [1];
        for (const pos of retirePos) {
          const s = expanded[pos];
          const v = vals[pos];
          let winProb = 0;
          if (!slotHasByproduct[s]) {
            winProb = v > 0 ? 1 : 0;
          } else {
            const kT = v >>> 8;
            const kB = v & 0xff;
            if (kT > 0) winProb = kB === 0 ? 1 : kT / (kT + kB);
          }
          if (winProb === 0) continue;
          const nextDelta = new Array<number>(deltaProbs.length + 1).fill(0);
          const loseProb = 1 - winProb;
          for (let d = 0; d < deltaProbs.length; d++) {
            nextDelta[d] += deltaProbs[d] * loseProb;
            nextDelta[d + 1] += deltaProbs[d] * winProb;
          }
          deltaProbs = nextDelta;
        }

        for (let d = 0; d < deltaProbs.length; d++) {
          const dp = deltaProbs[d];
          if (dp === 0) continue;
          const nk = encodeState(k + d, keptVals);
          retiredStates.set(nk, (retiredStates.get(nk) ?? 0) + prob * dp);
        }
      }
      states = retiredStates;
    }

    frontier = nextFrontier;
  }

  const out = new Float64Array(maxYield + 1);
  for (const [key, prob] of states) {
    const { k } = decodeState(key);
    if (k >= 0 && k <= maxYield) out[k] += prob;
  }
  return normalizePmf(out);
}

/** 确定性固定种子蒙特卡洛抽样 + 指数倾斜均值对齐。 */
function solveComponentMonteCarlo(
  plants: ComponentPlant[],
  slotCount: number,
  maxYield: number,
  p: number,
  exactMean: number,
  sampleCount: number,
  seed: number,
): Float64Array {
  // 极端稀疏稀有事件：若普通蒙特卡洛预期非零样本极少，优先使用精确 P(0) 驱动的零截断泊松局部近似
  const hasByproduct = plants.some((pl) => pl.byproductChecks > 0);
  if (exactMean * sampleCount < 25) {
    const rare = buildRareEventFallbackPmf(plants, maxYield, p, exactMean, hasByproduct);
    if (rare !== null) return rare;
  }

  const rand = createSeededRng(seed);
  const cdfCache = new Map<number, Float64Array>();
  const getCdf = (n: number): Float64Array => {
    let cdf = cdfCache.get(n);
    if (!cdf) {
      cdf = buildBinomialCdf(n, p);
      cdfCache.set(n, cdf);
    }
    return cdf;
  };

  const prepared = plants.map((pl) => {
    const fullSlots = new Int32Array(pl.degree);
    for (let j = 0; j < pl.degree; j++) {
      fullSlots[j] = j < pl.localSlots.length ? pl.localSlots[j] : -1;
    }
    return {
      slots: fullSlots,
      degree: pl.degree,
      targetCdf: pl.targetChecks > 0 ? getCdf(pl.targetChecks) : null,
      byproductCdf: pl.byproductChecks > 0 ? getCdf(pl.byproductChecks) : null,
    };
  });

  const slotT = new Int32Array(slotCount);
  const slotB = new Int32Array(slotCount);
  const touched = new Int32Array(slotCount);
  const counts = new Float64Array(maxYield + 1);

  for (let trial = 0; trial < sampleCount; trial++) {
    let touchedLen = 0;
    for (let i = 0; i < prepared.length; i++) {
      const pl = prepared[i];
      const deg = pl.degree;
      const slots = pl.slots;

      if (pl.targetCdf !== null) {
        const hits = sampleBinomial(pl.targetCdf, rand());
        for (let h = 0; h < hits; h++) {
          const s = slots[Math.floor(rand() * deg)];
          if (s < 0) continue;
          if (slotT[s] === 0 && slotB[s] === 0) touched[touchedLen++] = s;
          slotT[s]++;
        }
      }

      if (pl.byproductCdf !== null) {
        const hits = sampleBinomial(pl.byproductCdf, rand());
        for (let h = 0; h < hits; h++) {
          const s = slots[Math.floor(rand() * deg)];
          if (s < 0) continue;
          if (slotT[s] === 0 && slotB[s] === 0) touched[touchedLen++] = s;
          slotB[s]++;
        }
      }
    }

    let yieldCount = 0;
    for (let t = 0; t < touchedLen; t++) {
      const s = touched[t];
      const kt = slotT[s];
      const kb = slotB[s];
      if (kt > 0) {
        if (kb === 0 || rand() * (kt + kb) < kt) {
          yieldCount++;
        }
      }
      slotT[s] = 0;
      slotB[s] = 0;
    }

    counts[Math.min(maxYield, yieldCount)]++;
  }

  for (let k = 0; k <= maxYield; k++) counts[k] /= sampleCount;
  // 纯目标分量精确锁定 P(0) = (1 - p)^totalTargetChecks，避免抽样波动影响「至少 1 株」概率
  if (!hasByproduct) {
    let totalTargetChecks = 0;
    for (const pl of plants) totalTargetChecks += pl.targetChecks;
    const exactP0 = Math.pow(1 - p, totalTargetChecks);
    return alignPositiveYield(counts, exactP0, exactMean);
  }
  return tiltPmfToMean(counts, exactMean);
}

/**
 * 计算保留同一次判定互斥关系的精确/确定性抽样目标产量分布与分色期望。
 */
export function computeMutuallyExclusiveYieldDistribution(
  plants: ReadonlyArray<YieldPlantInput>,
  totalSlots: number,
  targetCount: number,
  effectiveRate: number,
  options: YieldDistributionOptions = {},
): YieldDistributionResult {
  const p = Math.max(0, Math.min(1, effectiveRate));
  const perTargetExpected = new Array<number>(targetCount).fill(0);

  if (plants.length === 0 || totalSlots <= 0 || p <= 0) {
    return {
      expectedTargetYield: 0,
      atLeastOneProb: 0,
      maxPossibleYield: 0,
      activeTargetSpawnSlots: 0,
      estimationMethod: 'exact',
      pmf: [1],
      perTargetExpected,
    };
  }

  // 1. 按空位汇总各度（d=1..4）的目标判定与副产物判定，解析求解精确空位目标胜出率
  const slotTotalByDeg = Array.from({ length: totalSlots }, () => new Int32Array(5));
  const slotTargetByDeg = Array.from({ length: totalSlots }, () => new Int32Array(5));
  const slotPerTargetByDeg = Array.from(
    { length: totalSlots },
    () => new Map<number, Int32Array>(),
  );
  const slotHasTarget = new Uint8Array(totalSlots);

  for (const pl of plants) {
    const d = pl.slots.length;
    if (d <= 0 || d > 4) continue;
    const totalChecks = pl.totalTargetChecks + pl.byproductChecks;
    if (totalChecks <= 0) continue;
    for (const s of pl.slots) {
      slotTotalByDeg[s][d] += totalChecks;
      if (pl.totalTargetChecks > 0) {
        slotHasTarget[s] = 1;
        slotTargetByDeg[s][d] += pl.totalTargetChecks;
        const map = slotPerTargetByDeg[s];
        for (const tc of pl.targetChecks) {
          let arr = map.get(tc.targetIdx);
          if (!arr) {
            arr = new Int32Array(5);
            map.set(tc.targetIdx, arr);
          }
          arr[d] += tc.count;
        }
      }
    }
  }

  const slotExactTargetProb = new Float64Array(totalSlots);
  let activeTargetSpawnSlots = 0;
  let expectedTargetYield = 0;

  for (let s = 0; s < totalSlots; s++) {
    if (!slotHasTarget[s]) continue;
    activeTargetSpawnSlots++;
    const tot = slotTotalByDeg[s];
    const tgt = slotTargetByDeg[s];
    const perMap = slotPerTargetByDeg[s];

    let sumTot = 0;
    let sumTgt = 0;
    for (let d = 1; d <= 4; d++) {
      sumTot += tot[d];
      sumTgt += tgt[d];
    }

    if (sumTgt === sumTot && perMap.size === 1) {
      // 单目标无副产物快路径：1 - Π(1 - p/d)^n_d
      let noHit = 1;
      for (let d = 1; d <= 4; d++) {
        if (tot[d] > 0) noHit *= Math.pow(1 - Math.min(1, p / d), tot[d]);
      }
      const prob = Math.max(0, Math.min(1, 1 - noHit));
      slotExactTargetProb[s] = prob;
      expectedTargetYield += prob;
      const [onlyTargetIdx] = perMap.keys();
      perTargetExpected[onlyTargetIdx] += prob;
      continue;
    }

    // 通用精确路径：对每个有目标判定的度 d 计算 w_d = (p/d) * E[1 / (1 + Z_{-c})]
    const weightByDeg = new Float64Array(5);
    const reduced = new Int32Array(5);
    const dpScratch = new Float64Array(sumTot + 1);
    for (let d = 1; d <= 4; d++) {
      if (tgt[d] <= 0) continue;
      for (let k = 1; k <= 4; k++) reduced[k] = tot[k];
      reduced[d]--;
      const { dp: dpOther, len } = poissonBinomialByDegree(reduced, p, dpScratch);
      let invExp = 0;
      for (let k = 0; k < len; k++) {
        invExp += dpOther[k] / (k + 1);
      }
      weightByDeg[d] = Math.min(1, p / d) * invExp;
    }

    let slotProb = 0;
    for (const [targetIdx, arr] of perMap) {
      let tExp = 0;
      for (let d = 1; d <= 4; d++) {
        if (arr[d] > 0) tExp += arr[d] * weightByDeg[d];
      }
      perTargetExpected[targetIdx] += tExp;
      slotProb += tExp;
    }
    slotExactTargetProb[s] = Math.max(0, Math.min(1, slotProb));
    expectedTargetYield += slotExactTargetProb[s];
  }

  if (activeTargetSpawnSlots === 0) {
    return {
      expectedTargetYield: 0,
      atLeastOneProb: 0,
      maxPossibleYield: 0,
      activeTargetSpawnSlots: 0,
      estimationMethod: 'exact',
      pmf: [1],
      perTargetExpected,
    };
  }

  // 2. 剔除纯副产物空位，提取相关花株并按目标可达空位划分连通分量
  const targetSlotToDense = new Int32Array(totalSlots).fill(-1);
  const denseToOrigSlot: number[] = [];
  for (let s = 0; s < totalSlots; s++) {
    if (slotHasTarget[s]) {
      targetSlotToDense[s] = denseToOrigSlot.length;
      denseToOrigSlot.push(s);
    }
  }

  const relevantPlants: Array<{
    denseSlots: number[];
    degree: number;
    targetChecks: number;
    byproductChecks: number;
  }> = [];
  const slotToPlants: number[][] = Array.from({ length: denseToOrigSlot.length }, () => []);

  for (const pl of plants) {
    const denseSlots: number[] = [];
    for (const s of pl.slots) {
      const ds = targetSlotToDense[s];
      if (ds !== -1) denseSlots.push(ds);
    }
    if (denseSlots.length === 0) continue;
    const pIdx = relevantPlants.length;
    relevantPlants.push({
      denseSlots,
      degree: pl.slots.length,
      targetChecks: pl.totalTargetChecks,
      byproductChecks: pl.byproductChecks,
    });
    for (const ds of denseSlots) slotToPlants[ds].push(pIdx);
  }

  const visitedPlant = new Uint8Array(relevantPlants.length);
  const visitedSlot = new Uint8Array(denseToOrigSlot.length);
  const sampleCount = Math.max(
    256,
    Math.min(65536, Math.trunc(options.sampleCount ?? DEFAULT_YIELD_SAMPLE_COUNT)),
  );
  const baseSeed = options.seed ?? DEFAULT_YIELD_SEED;

  let totalPmf = Float64Array.from([1]);
  let usedMonteCarlo = false;
  let compIndex = 0;

  for (let startSlot = 0; startSlot < denseToOrigSlot.length; startSlot++) {
    if (visitedSlot[startSlot]) continue;

    // BFS 收集当前连通分量
    const compDenseSlots: number[] = [];
    const compPlantIds: number[] = [];
    const queueSlots: number[] = [startSlot];
    visitedSlot[startSlot] = 1;

    while (queueSlots.length > 0) {
      const ds = queueSlots.pop()!;
      compDenseSlots.push(ds);
      for (const pIdx of slotToPlants[ds]) {
        if (visitedPlant[pIdx]) continue;
        visitedPlant[pIdx] = 1;
        compPlantIds.push(pIdx);
        for (const ns of relevantPlants[pIdx].denseSlots) {
          if (!visitedSlot[ns]) {
            visitedSlot[ns] = 1;
            queueSlots.push(ns);
          }
        }
      }
    }

    const denseToLocal = new Map<number, number>();
    let compExactMean = 0;
    for (let i = 0; i < compDenseSlots.length; i++) {
      const ds = compDenseSlots[i];
      denseToLocal.set(ds, i);
      compExactMean += slotExactTargetProb[denseToOrigSlot[ds]];
    }

    let compTargetChecks = 0;
    let compByproductChecks = 0;
    const compPlants: ComponentPlant[] = compPlantIds.map((pIdx) => {
      const rp = relevantPlants[pIdx];
      compTargetChecks += rp.targetChecks;
      compByproductChecks += rp.byproductChecks;
      return {
        localSlots: rp.denseSlots.map((ds) => denseToLocal.get(ds)!),
        degree: rp.degree,
        targetChecks: rp.targetChecks,
        byproductChecks: rp.byproductChecks,
      };
    });

    const compMaxYield = Math.min(compTargetChecks, compDenseSlots.length);
    let compPmf: Float64Array | null = null;

    if (compByproductChecks === 0) {
      compPmf = solvePureComponentExact(compPlants, compDenseSlots.length, compMaxYield, p);
    } else {
      compPmf = solveMixedComponentExact(compPlants, compDenseSlots.length, compMaxYield, p);
    }

    if (compPmf === null) {
      usedMonteCarlo = true;
      const compSeed = (baseSeed ^ Math.imul(compIndex + 1, 0x9e3779b1)) | 0;
      compPmf = solveComponentMonteCarlo(
        compPlants,
        compDenseSlots.length,
        compMaxYield,
        p,
        compExactMean,
        sampleCount,
        compSeed,
      );
    }

    totalPmf = convolvePmf(totalPmf, compPmf);
    compIndex++;
  }

  totalPmf = normalizePmf(totalPmf);
  const maxPossibleYield = totalPmf.length - 1;
  const atLeastOneProb = totalPmf.length > 1 ? Math.max(0, Math.min(1, 1 - totalPmf[0])) : 0;

  return {
    expectedTargetYield,
    atLeastOneProb,
    maxPossibleYield,
    activeTargetSpawnSlots,
    estimationMethod: usedMonteCarlo ? 'monte_carlo' : 'exact',
    ...(usedMonteCarlo ? { sampleCount } : {}),
    pmf: Array.from(totalPmf),
    perTargetExpected,
  };
}
