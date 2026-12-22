import {
  EXPANDED_SEARCH_SIDE, getMultiRecipeByproductColors, getRecipeByproductColors, summarizeFlowerLayout,
  type FlowerColorId, type FlowerRecipe, type SolveMultiRecipeParams as Params, type SolveMultiRecipeResult as Layout,
} from './flowerHybrid';

// 库存悬殊时，每株稀有亲本独占一个 3×3 区块。先种互不相邻的四角，再向边上补种，
// 至少留一格供中心出苗。区块间优先空两格。只能空一格时，共享落点由整盘评分处理。
function* surroundMinority(params: Params, recipe: FlowerRecipe, side: number): Generator<Layout> {
  if (params.quantityMode !== 'fixed_pair' || recipe.parentA === recipe.parentB) return;
  const { unusedByColor } = summarizeFlowerLayout(params, []);
  const { parentA, parentB, result } = recipe;
  const a = unusedByColor[parentA]!;
  const b = unusedByColor[parentB]!;
  const count = Math.min(a, b);
  const stock = Math.max(a, b);
  if (!count || count > Math.floor((side + 1) / 4) ** 2) return;
  const [center, outer] = a < b ? [parentA, parentB] : [parentB, parentA];
  const separate = getRecipeByproductColors(params.family, outer, outer, result).length > 0;
  if (stock < (separate ? 4 : 5) * count) return;
  const height = Math.ceil(Math.sqrt(count));
  const width = Math.ceil(count / height);
  const dx = width * 5 - 2 <= side ? 5 : 4;
  const dy = height * 5 - 2 <= side ? 5 : 4;
  const rows = (height - 1) * dy + 3;
  const cols = (width - 1) * dx + 3;

  // 先用外沿区块，再交错填内圈，让缺口分散到更多共享落点附近。
  const blocks = Array.from({ length: width * height }, (_, i) => {
    const r = Math.floor(i / width);
    const c = i % width;
    const edges = Number(!r || r === height - 1) + Number(!c || c === width - 1);
    return { start: r * dy * cols + c * dx, edges, parity: (r + c) % 2 };
  }).sort((x, y) => y.edges - x.edges || x.parity - y.parity);
  const offsets = [0, 2, 2 * cols, 2 * cols + 2, 1, cols, cols + 2];
  // 较高成功率下，给中心留两个正交落点可能胜过多一对判定。至多生成两阵。
  const full = Math.min(stock, count * (separate ? 4 : 7));
  for (const total of full > 6 * count ? [full, 6 * count] : [full]) {
    const cells: Layout['cells'] = Array(rows * cols).fill(null);
    for (let i = 0; i < count; i++) {
      const { start } = blocks[i];
      cells[start + cols + 1] = { family: params.family, color: center };
      const neighbors = Math.floor(total / count) + Number(i < total % count);
      for (let k = 0; k < neighbors; k++) cells[start + offsets[k]] = { family: params.family, color: outer };
    }
    yield {
      rows, cols, cells, obstacles: Array(cells.length).fill(false), boundaryMode: 'open_grass',
      ...summarizeFlowerLayout(params, cells),
    };
  }
}

/**
 * 不限空间的构造起点。相隔两格的区块不会配对，也不会争用同一落点。
 * 单配方尝试整阵重排，混种只在原阵外补种。逐色门槛和优劣仍由调用方全盘复核。
 */
export function* flowerPatterns(params: Params, field: Layout, maxSide: number): Generator<Layout> {
  if (params.spaceMode !== 'unbounded' || field.boundaryMode !== 'open_grass' || field.obstacles.some(Boolean)) return;
  const side = Math.min(maxSide, EXPANDED_SEARCH_SIDE);
  if (side < Math.max(2, field.rows, field.cols)) return;
  const targets = new Set(params.recipes.map(r => r.result));
  const stock = summarizeFlowerLayout(params, field.cells);

  function build(recipe: FlowerRecipe, mode: 'blocks' | 'strips' | 'extend'): Layout | undefined {
    const extend = mode === 'extend';
    const budget = extend ? stock : summarizeFlowerLayout(params, []);
    const { parentA, parentB } = recipe;
    const self = parentA === parentB;
    const a = budget.unusedByColor[parentA]!;
    const b = budget.unusedByColor[parentB]!;
    let left = params.quantityMode === 'auto_split' ? budget.totalUnused :
      self ? a : 2 * Math.min(a, b) + Number(a !== b);
    if (left < 2) return;

    // 某亲本自交会串色时，亲本对之间空一列，避免同色相邻。
    const separate = !self && getMultiRecipeByproductColors([recipe], params.recipes[0].id)
      .some(c => !targets.has(c));
    const cells: Layout['cells'] = Array(side * side).fill(null);
    if (extend) field.cells.forEach((cell, i) => {
      if (cell) cells[Math.floor(i / field.cols) * side + i % field.cols] = { ...cell };
    });
    let rows = extend ? field.rows : 2;
    let cols = extend ? field.cols : 2;
    const plant = (row: number, col: number, color: FlowerColorId) => {
      cells[row * side + col] = { family: params.family, color };
      rows = Math.max(rows, row + 1);
      cols = Math.max(cols, col + 1);
      left--;
    };
    const blocks = mode === 'blocks';
    const span = blocks ? Math.min(side, Math.ceil(Math.sqrt(left / 4)) * 4 - 2) : side;
    const strip = (offset: number, length: number, vertical: boolean) => {
      for (let i = 0; i < length && left; i += separate ? 2 : 1) {
        if (blocks && i % 4 >= 2) continue;
        // 奇数余量只能接在已有配对旁，不能单独起一块。
        if (left === 1 && (separate || i === 0 || (blocks && i % 4 === 0))) break;
        const row = vertical ? i : offset;
        const col = vertical ? offset : i;
        plant(row, col, a >= b ? parentA : parentB);
        if (left) plant(row + Number(!vertical), col + Number(vertical), a >= b ? parentB : parentA);
      }
    };
    const before = left;
    for (let r = extend ? field.rows + 2 : 0; r + 1 < side && left >= 2; r += 4) strip(r, span, false);
    if (extend) {
      for (let c = field.cols + 2; c + 1 < side && left >= 2; c += 4) strip(c, field.rows, true);
    }
    if (left === before) return;
    const trimmed = Array.from({ length: rows * cols }, (_, i) => cells[Math.floor(i / cols) * side + i % cols]);
    return {
      rows, cols, cells: trimmed, obstacles: Array(trimmed.length).fill(false), boundaryMode: 'open_grass',
      ...summarizeFlowerLayout(params, trimmed),
    };
  }

  const [first] = params.recipes;
  if (params.recipes.length === 1) {
    if (first.parentA === first.parentB) {
      const blocks = build(first, 'blocks');
      if (blocks) yield blocks;
    }
    const strips = build(first, 'strips');
    if (strips) yield strips;
    yield* surroundMinority(params, first, side);
  }
  if (stock.totalUnused < 2) return;
  // 自交带通常能获得更多配对。同类候选先尝试用户优先的目标。
  const rank = (r: FlowerRecipe) => params.targetRanks?.[r.result] ?? 0;
  const recipes = [...params.recipes].sort((a, b) =>
    Number(b.parentA === b.parentB) - Number(a.parentA === a.parentB) || rank(b) - rank(a));
  for (const recipe of recipes) {
    const added = build(recipe, 'extend');
    if (added) yield added;
  }
}
