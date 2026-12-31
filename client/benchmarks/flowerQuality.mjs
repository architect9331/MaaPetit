// Node 24+。用独立模块 URL 加载同一次 Git 快照、仅替换评分器的快照和工作树。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { flowerCases } from './flowerCases.mjs';

const base = 'c3b2fc0dc3d4033ab5b27660a325638f05d40581';
const root = new URL('../../', import.meta.url);
const { values, positionals } = parseArgs({
  options: {
    seconds: { type: 'string', default: '5' }, shard: { type: 'string', default: '1/1' },
    score: { type: 'boolean' }, protect: { type: 'boolean' }, 'protect-quick': { type: 'boolean' },
    json: { type: 'boolean' },
  },
  allowPositionals: true,
});
const seconds = Number(values.seconds);
const [shard, shards, extra] = values.shard.split('/').map(Number);
assert(Number.isInteger(seconds) && seconds >= 1 && seconds <= 30, '--seconds 1..30');
assert(extra === undefined && Number.isInteger(shard) && Number.isInteger(shards) && shard >= 1 && shard <= shards, '--shard i/n');
const protectQuick = values['protect-quick'];
assert([values.score, values.protect, protectQuick].filter(Boolean).length <= 1,
  'Choose only one of --score, --protect and --protect-quick');

// 地址是 bench://<哪一版>/<client/src 下的路径>。score 版的旧求解器照旧引用 utils 里的评分器，拿到的是现在的这几个文件。
const scorer = ['flowerHybrid', 'flowerGarden', 'flowerYield', 'flowerLayout/flowerRequest', 'flowerLayout/flowerEmpiricalEval', 'flowerLayout/flowerFromScratch'];
registerHooks({
  resolve(name, context, next) {
    const from = context.parentURL?.startsWith('bench:') ? context.parentURL : undefined;
    if (name.startsWith('bench:') || (from && /^(?:\.|@\/)/.test(name))) {
      return { shortCircuit: true, url: new URL(name.replace(/^@/, ''), from).href };
    }
    return next(name, context);
  },
  load(url, context, next) {
    if (!url.startsWith('bench:')) return next(url, context);
    const { hostname: edition, pathname } = new URL(url);
    if (edition === 'score' && ['/utils/flowerHybrid', '/utils/flowerYield', '/utils/flowerEmpiricalEval'].includes(pathname)) {
      return { shortCircuit: true, format: 'module', source: scorer.map(file => `export * from 'bench://current/catalog/${file}';`).join('\n') };
    }
    const filename = 'client/src' + pathname + '.ts';
    const source = edition === 'current'
      ? readFileSync(new URL(filename, root), 'utf8')
      : execFileSync('git', ['show', base + ':' + filename], { cwd: root, encoding: 'utf8' });
    return { shortCircuit: true, format: 'module-typescript', source };
  },
});
const hy = await import('bench://original/utils/flowerHybrid');
const original = await import('bench://original/utils/flowerSolver');
const test = values.score ? await import('bench://score/utils/flowerSolver') : {
  ...await import('bench://current/catalog/flowerLayout/flowerSolver'), ...await import('bench://current/catalog/flowerLayout/flowerSearch'),
};

// 找到的阵一律交给基线的评分去评：工作树的评分变了，下面会报。它是近似值，不是页面上模拟出来的分布。
function audit(p, layout) {
  const { rows, cols, cells, obstacles, boundaryMode } = layout;
  const budget = hy.flowerBudget(p);
  const { parentColors, targetColors } = hy.getMultiRecipeTopology(budget.recipes);
  const used = hy.summarizeFlowerLayout(budget, cells);
  assert.equal(used.totalUsed, layout.totalUsed);
  assert.equal(used.totalUnused, layout.totalUnused);
  assert(used.totalUnused >= 0 && parentColors.every(c => used.unusedByColor[c] >= 0), 'inventory');
  assert.equal(cells.length, rows * cols);
  assert.equal(obstacles.length, cells.length);
  assert(cells.every((c, i) => !c || (c.family === p.family && parentColors.includes(c.color) && !obstacles[i])));
  if (p.spaceMode === 'custom') {
    assert(rows === p.rows && cols === p.cols && boundaryMode === p.boundaryMode);
    assert(obstacles.every((v, i) => v === !!p.obstacles?.[i]));
  } else assert(boundaryMode === 'open_grass' && !obstacles.some(Boolean));
  const garden = hy.evaluateGarden(rows, cols, cells, { ...p, obstacles, boundaryMode, targetFamily: p.family, targetColors,
    trialRoute: budget.recipes[0]?.id });
  const { score, expected } = original.inspectFlowerLayout(budget, layout);
  const checks = targetColors.map(c => garden.outcomeCounts.find(o => o.color === c)?.judgments ?? 0);
  const judgments = garden.targetJudgments;
  const attempts = score.effectiveAttempts ?? judgments;
  const daily = score.expectedYield;
  const isolated = cells.filter((plant, i) => {
    if (!plant) return false;
    const r = Math.floor(i / cols), c = i % cols;
    for (let y = Math.max(0, r - 1); y <= Math.min(rows - 1, r + 1); y++) {
      for (let x = Math.max(0, c - 1); x <= Math.min(cols - 1, c + 1); x++) {
        if (y * cols + x !== i && cells[y * cols + x]) return false;
      }
    }
    return true;
  }).length;
  return { primary: p.objective === 'max_expected' ? daily : attempts, judgments, attempts, daily, targetColors, checks,
    expected, byproduct: garden.byproductJudgments, blocked: garden.blockedCount, isolated, rows, cols };
}

const eps = 1e-6;
function compare(p, row, reversed) {
  function execute(engine, current) {
    const start = performance.now();
    const quick = engine.solveFlowerPlan(p, 'quick');
    const middle = performance.now();
    let first;
    const result = current && !values.score
      ? engine.searchFlowerPlan(p, quick, {
        quick, deadline: Date.now() + seconds * 1000, minimums: row.minimums,
        onCheckpoint: x => { if (x.progress.feasible) first ??= performance.now() - middle; },
      })
      : { layout: engine.solveFlowerPlan(p, 'deep', quick) };
    const ms = performance.now() - middle;
    return { ...result, quick, quickMs: middle - start, ms, first: first ?? (result.progress?.feasible ? ms : null) };
  }
  const early = reversed && !values.protect && !protectQuick ? execute(test, true) : null;
  const before = execute(original, false);
  if (!values.score) row.before = audit(p, before.layout);
  if (values.protect) row.minimums = Object.fromEntries(row.before.targetColors.map((c, i) => [c, row.before.expected[i]]));
  const budget = hy.flowerBudget(p);
  if (protectQuick) {
    // 模拟在 QUICK 预览上逐色点“保留”。界面跳过零值，使用未四舍五入的解析期望。
    row.deep = row.before;
    row.before = audit(p, before.quick);
    const { expected } = test.inspectFlowerLayout(budget, before.quick);
    assert(row.before.expected.every((v, i) => Math.abs(v - expected[i]) < 1e-8), 'QUICK expectation');
    row.minimums = Object.fromEntries(row.before.targetColors.flatMap((c, i) => expected[i] > 0 ? [[c, expected[i]]] : []));
  }
  const after = early ?? execute(test, true);
  Object.assign(row, { oldQuickMs: before.quickMs, oldMs: before.ms, quickMs: after.quickMs, ms: after.ms });
  assert(isDeepStrictEqual(before.quick, after.quick), 'QUICK mismatch');
  if (values.score) {
    assert(isDeepStrictEqual(before.layout, after.layout), 'DEEP mismatch');
    return 'equivalent';
  }
  const a = row.deep ?? row.before;
  const b = audit(p, after.layout);
  row.after = b;
  row.first = after.first;
  row.progress = after.progress;
  const { baselineReady, feasible, proof, timedOut } = after.progress;
  const skipped = !budget.recipes.length ? 'noRecipe' : budget.insufficient ? 'insufficient' : null;
  if (proof) assert(baselineReady && proof === (feasible ? 'optimal' : 'infeasible'), 'invalid proof');
  if (!feasible) {
    // 只有未找到合格方案时才允许原样回退。空阵与预算不足都不计入主目标持平。
    assert.equal(after.first, null, 'lost feasible checkpoint');
    assert(isDeepStrictEqual(before.quick, after.layout), 'changed QUICK without a feasible candidate');
    if (skipped) {
      assert(!baselineReady && !timedOut && !after.layout.totalUsed, 'unexpected search without valid parents');
      return skipped;
    }
    if (!baselineReady) {
      assert(timedOut, 'missing DEEP result');
      return 'noBaseline';
    }
    assert(protectQuick, 'lost feasible baseline');
    return 'unmet';
  }
  assert(!skipped && baselineReady, 'feasible without DEEP baseline');
  const scanned = test.inspectFlowerLayout(budget, after.layout);
  assert.equal(scanned.score.targetJudgments, b.judgments);
  assert(Math.abs(scanned.score.expectedYield - b.daily) < 1e-8, 'total expectation');
  assert(b.expected.every((v, i) => Math.abs(scanned.expected[i] - v) < 1e-8), 'per-color expectation');
  assert(b.primary >= row.before.primary - eps, 'primary objective');
  assert(b.byproduct <= (p.strictNoByproduct ? 0 : a.byproduct), 'byproducts');
  assert(b.blocked <= a.blocked && b.isolated <= a.isolated, 'blocked or isolated');
  assert(Math.max(a.rows, a.cols) > hy.MAX_PLACEMENT_SIDE || Math.max(b.rows, b.cols) <= hy.MAX_PLACEMENT_SIDE, 'placement');
  assert(a.checks.every((v, i) => b.checks[i] >= Math.min(1, v)), 'per-color checks');
  if (row.minimums) assert(b.targetColors.every((c, i) => b.expected[i] >= (row.minimums[c] ?? 0) - 1e-9), 'per-color floor');
  row.delta = b.primary - row.before.primary;
  row.drop = row.before.expected.some((v, i) => b.expected[i] < v - eps);
  if (protectQuick) row.deltaDeep = b.primary - a.primary;
  return 'feasible';
}

function summary(rows) {
  const statuses = Object.groupBy(rows, r => r.status);
  const n = status => statuses[status]?.length ?? 0;
  const output = { n: rows.length, failed: n('failed') };
  const timed = rows.filter(r => !['failed', 'noRecipe', 'insufficient'].includes(r.status));
  if (values.score) output.equivalent = n('equivalent');
  else {
    const scored = statuses.feasible ?? [];
    const mixed = scored.filter(r => r.before.expected.length > 1);
    Object.assign(output, {
      noRecipe: n('noRecipe'), insufficient: n('insufficient'), noBaseline: n('noBaseline'),
      unmet: n('unmet'), feasible: scored.length,
      up: scored.filter(r => r.delta > eps).length, same: scored.filter(r => Math.abs(r.delta) <= eps).length,
      down: scored.filter(r => r.delta < -eps).length,
      yieldDown: scored.filter(r => r.after.daily < r.before.daily - eps).length,
      mixed: mixed.length, mixedDown: mixed.filter(r => r.drop).length,
      proof: timed.filter(r => r.progress.proof).length,
      optimal: scored.filter(r => r.progress.proof === 'optimal').length,
      infeasible: timed.filter(r => r.progress.proof === 'infeasible').length,
      timeout: timed.filter(r => r.progress.timedOut).length,
      overBudget: timed.filter(r => r.ms > seconds * 1000).length,
    });
    if (protectQuick) output.belowDeep = scored.filter(r => r.deltaDeep < -eps).length;
  }
  for (const field of values.score ? ['oldQuickMs', 'quickMs', 'oldMs', 'ms'] : ['oldMs', 'first', 'ms']) {
    const times = timed.map(r => r[field]).filter(Number.isFinite).sort((a, b) => a - b);
    for (const p of [50, 95]) output[field + 'P' + p] = times[Math.ceil(times.length * p / 100) - 1]?.toFixed(1);
  }
  return output;
}

const cases = flowerCases(hy);
const groups = positionals.length ? positionals : Object.keys(cases);
const rows = [];
for (const group of groups) {
  assert(Object.hasOwn(cases, group), 'Unknown group ' + group);
  for (const [i, p] of cases[group].entries()) {
    if (i % shards !== shard - 1) continue;
    const row = { group, i, objective: p.objective, kind: hy.getMultiRecipeTopology(p.recipes).kind };
    try {
      row.status = compare(p, row, rows.length % 2 === 1);
    } catch (e) {
      row.status = 'failed';
      row.error = e.message;
      console.error(group, i, e.message);
      process.exitCode = 1;
    }
    rows.push(row);
    if (values.json) console.log(JSON.stringify(row));
  }
}
const results = Object.fromEntries(groups.map(group => [group, summary(rows.filter(r => r.group === group))]));
results.all = summary(rows);
if (values.json) console.log(JSON.stringify({ base, node: process.version, values, results }));
else console.table(results);
