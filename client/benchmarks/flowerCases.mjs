// 只用基线提交的配方顺序和规则生成输入。目标排序、障碍和空库存都属于输入的一部分。
const checks = 'max_judgments';
const yieldMax = 'max_expected';
const fixed = 'fixed_pair';
const split = 'auto_split';
const unlimited = 'unlimited';
const open = 'open_grass';
const wall = 'walled';
const grid = (size, value) => Array.from({ length: size }, (_, i) => value(i));
const byColor = (colors, value) => Object.fromEntries(colors.map((color, i) => [color, value(i)]));
const ranks = targets => byColor(targets, i => targets.length - i);
const random = seed => () => ((seed = Math.imul(1664525, seed) + 1013904223 >>> 0) / 2 ** 32);

export function flowerCases(hy) {
  const cases = {};
  const recipes = (...indices) => indices.map(i => hy.FLOWER_RECIPES[i]);
  const defaults = {
    rows: 7, cols: 7, spaceMode: 'custom', boundaryMode: wall, quantityMode: fixed, totalCount: 25,
    objective: yieldMax, strictNoByproduct: true, baseRate: 0.08, guestWaterCount: 0, npcWaterCount: 0,
  };
  function add(group, selected, options) {
    const p = { ...defaults, colorCounts: {}, ...options, family: selected[0]?.family ?? 'winter_adonis', recipes: selected };
    p.effectiveRate = hy.computeEffectiveBreedingRate(p.baseRate, p.guestWaterCount, p.npcWaterCount);
    (cases[group] ??= []).push(p);
  }

  // 四个曾经出现退火回退的场景、常用示例、全部试算路线。
  for (const [indices, rows, cols, blocked, objective] of [
    [[44], 8, 6, [0], yieldMax], [[44], 6, 7, [40], yieldMax],
    [[4], 6, 7, [15], checks], [[44, 45], 7, 7, [14, 40, 44], yieldMax],
  ]) {
    add('verify', recipes(...indices), {
      rows, cols, obstacles: grid(rows * cols, i => blocked.includes(i)), objective, targetRanks: {},
      quantityMode: indices.length > 1 ? split : unlimited, totalCount: indices.length > 1 ? 33 : 27,
    });
  }
  for (const [orange, white, objective] of [[23, 92, checks], [23, 92, yieldMax], [25, 58, yieldMax]]) {
    add('demo', recipes(44), {
      spaceMode: 'unbounded', boundaryMode: open, objective, totalCount: orange + white, colorCounts: { orange, white },
    });
  }
  const obstacles = grid(49, i => [0, 24, 48].includes(i));
  const colorCounts = { orange: 10, white: 15 };
  add('demo', recipes(44), { obstacles, colorCounts });
  for (const r of hy.TRIAL_RECIPES) for (const objective of [checks, yieldMax]) {
    add('trial', [r], { obstacles, objective, colorCounts: { [r.parentA]: 10, [r.parentB]: 15 } });
  }

  // 小田、单障碍逐格扫过、亲本比例及边界尺寸。
  const tiny = [
    [[44], [2, 6]], [[44], [3, 5]], [[4], [8]], [[2], [4, 4]], [[20], [4, 4]],
    [[44, 45], [4, 2, 2]], [[35, 36, 37], [2, 2, 2, 2]], [[20, 21], [4, 4]],
  ];
  for (const [indices, amounts] of tiny) {
    const selected = recipes(...indices);
    const { parentColors } = hy.getMultiRecipeTopology(selected);
    for (const blocked of [[], [4], [1, 5], [0, 3, 5, 10]]) {
      if (amounts.length > 2 && !blocked.length) continue;
      const cols = blocked.length === 4 ? 4 : 3;
      for (const boundaryMode of [open, wall]) {
        for (const strictNoByproduct of indices.length === 1 && indices[0] === 20 ? [true, false] : [true]) {
          for (const objective of [yieldMax, checks]) add('exact', selected, {
            rows: 3, cols, obstacles: grid(3 * cols, i => blocked.includes(i)), boundaryMode, objective,
            strictNoByproduct, totalCount: 8, colorCounts: byColor(parentColors, i => amounts[i]),
          });
        }
      }
    }
  }
  for (const [rows, cols] of [[7, 7], [8, 6]]) for (const objective of [yieldMax, checks]) {
    for (const quantityMode of [fixed, unlimited, split]) for (let k = 0; k < rows * cols; k++) {
      add('sweep', recipes(44), { rows, cols, objective, quantityMode, colorCounts, obstacles: grid(rows * cols, i => i === k) });
    }
  }
  for (const [orange, white] of [
    [1, 8], [3, 11], [4, 16], [6, 12], [8, 24], [12, 12], [14, 42], [16, 60], [18, 72], [20, 80],
    [23, 75], [23, 80], [23, 86], [23, 91], [23, 92], [23, 99], [25, 99], [35, 35], [35, 80],
    [45, 90], [60, 60], [80, 80], [99, 99], [99, 23], [99, 12], [99, 6],
  ]) for (const objective of [checks, yieldMax]) add('dimensions', recipes(44), {
    spaceMode: 'unbounded', boundaryMode: open, rows: 5, obstacles: [], objective,
    colorCounts: { orange, white }, totalCount: orange + white,
  });

  // 遍历同花系所有连通子集。每组依次跑六个固定环境和两个可复现的随机环境。
  const groups = Object.values(Object.groupBy(hy.FLOWER_RECIPES, r => r.family));
  for (const family of groups) for (let mask = 1; mask < 2 ** family.length; mask++) {
    const selected = family.filter((_, i) => mask & (1 << i));
    const { parentColors, targetColors, kind } = hy.getMultiRecipeTopology(selected);
    if (kind === 'disconnected') continue;
    const self = parentColors.length === 1;
    const matrix = (rows, cols, blocked, options) => add('matrix', selected, {
      rows, cols, obstacles: grid(rows * cols, i => blocked.includes(i)), totalCount: 22, targetRanks: {},
      colorCounts: byColor(parentColors, () => self ? 12 : 6), ...options,
    });
    matrix(5, 7, [], { boundaryMode: open, objective: checks, strictNoByproduct: false });
    matrix(6, 5, [1, 3, 11, 15, 17], {
      targetRanks: ranks(targetColors), colorCounts: byColor(parentColors, i => self ? 12 : 4 + i),
    });
    matrix(5, 8, [2, 10, 18, 26, 34, 39], {
      boundaryMode: open, quantityMode: self ? fixed : split, totalCount: 14, baseRate: 0.02,
    });
    matrix(7, 7, [0, 5, 6, 12, 17, 25, 30, 32, 41], {
      quantityMode: unlimited, objective: checks, strictNoByproduct: false, guestWaterCount: 2, npcWaterCount: 1,
    });
    matrix(8, 6, [6, 8, 10, 11, 15, 24, 27, 31, 38, 46], {
      boundaryMode: open, baseRate: 0.25, guestWaterCount: 4, npcWaterCount: 4,
      colorCounts: byColor(parentColors, i => self ? 12 : (i ? 11 : 3)),
    });
    matrix(6, 8, [2, 11, 13, 19, 27, 29, 35, 46], {
      quantityMode: self ? unlimited : split, objective: checks, targetRanks: ranks(targetColors),
      baseRate: 0.14, guestWaterCount: 1, npcWaterCount: 3,
    });
  }
  const unique = new Map([...cases.exact, ...cases.matrix].map(p => [p.recipes.map(r => r.id).join(','), p.recipes]));
  const rand = random(239715347);
  const pick = values => values[Math.floor(rand() * values.length)];
  for (const objective of [yieldMax, checks]) for (const selected of unique.values()) {
    const { parentColors, targetColors } = hy.getMultiRecipeTopology(selected);
    const rows = pick([5, 6, 7, 8, 9, 10]), cols = pick([5, 6, 7, 8, 9]), density = pick([0, 0.07, 0.15, 0.28]);
    const obstacles = grid(rows * cols, () => rand() < density);
    const free = obstacles.filter(x => !x).length;
    add('holdout', selected, {
      rows, cols, obstacles, objective,
      colorCounts: byColor(parentColors, () => Math.ceil(free * (0.3 + rand() * 0.9) / parentColors.length)),
      quantityMode: pick(parentColors.length === 1 ? [fixed, unlimited] : [fixed, split, unlimited]),
      totalCount: Math.max(parentColors.length * 2, Math.ceil(free * (0.25 + rand() * 0.6))),
      strictNoByproduct: rand() < 0.5, baseRate: pick([0.02, 0.08, 0.08, 0.15, 0.4]),
      guestWaterCount: pick([0, 1, 3]), npcWaterCount: pick([0, 2, 4]),
      targetRanks: rand() < 0.5 ? {} : byColor(targetColors, i => i + 1), boundaryMode: pick([open, wall]),
    });
  }

  // 压力输入覆盖求解层上限，含超出看板范围的库存、裁剪前概率和大画布稀疏田。
  const layouts = [recipes(44), recipes(44, 45, 46, 47), recipes(35, 36, 37, 38, 39), recipes(4)];
  for (const [k, [rows, cols, totalCount, quantityMode, objective, baseRate, strictNoByproduct]] of [
    [7, 7, 999, split, yieldMax, 0.08, false], [32, 29, 161, fixed, yieldMax, 0.01, true],
    [32, 32, 0, unlimited, checks, 0.95, false], [7, 7, 999, fixed, yieldMax, 0.25, true],
    [32, 32, 159, split, yieldMax, 0.11, false], [21, 32, 999, split, checks, 0.2, true],
    [32, 31, 2, fixed, checks, 0.08, true],
  ].entries()) for (const selected of layouts) {
    const { parentColors, targetColors } = hy.getMultiRecipeTopology(selected);
    const boundaryMode = k === 1 || k === 5 ? wall : open;
    add('stress', selected, {
      rows, cols, totalCount, quantityMode, objective, baseRate, strictNoByproduct, boundaryMode,
      guestWaterCount: k % 5, npcWaterCount: 4 - k % 5, spaceMode: rows === 7 ? 'unbounded' : 'custom',
      obstacles: rows === 7 ? [] : grid(rows * cols, i => k === 6 ? i < 986 : boundaryMode === wall && [0, 6].includes(i % 13)),
      targetRanks: ranks(targetColors),
      colorCounts: byColor(parentColors, () => k === 3 ? 999 : Math.ceil((totalCount + 1) / parentColors.length)),
    });
  }

  // 额外样本使用另一组种子。覆盖增量评分切换、库存缺失与显式零、极端配比、默认品质优先档位。
  const fresh = random(0x294d731);
  for (const [i, [rows, cols]] of [[15, 15], [16, 16], [13, 20], [9, 29], [17, 17], [32, 32]].entries()) {
    for (const objective of [checks, yieldMax]) add('fresh', recipes(44, 45, 46, 47), {
      rows, cols, objective, obstacles: grid(rows * cols, () => fresh() < (i % 2 ? 0.15 : 0.64)),
      boundaryMode: i % 2 ? wall : open, quantityMode: split, totalCount: 99,
      baseRate: i % 2 ? 0.005 : 0.5, guestWaterCount: i % 5, npcWaterCount: i % 5,
      targetRanks: { cream: 1, blush: 1, sky_blue: 2, frostwhite: 3 },
    });
  }
  for (const stock of [{}, { orange: 0, white: 12, red: 9 }, { white: 0 }, { white: 1, orange: 999, red: 1 }]) {
    add('fresh', recipes(44, 45), { colorCounts: stock });
  }
  add('fresh', [], {});
  add('fresh', recipes(4), { colorCounts: { teal: 1 } });
  add('fresh', recipes(44, 45, 46, 47), { quantityMode: split, totalCount: 4 });
  return cases;
}
