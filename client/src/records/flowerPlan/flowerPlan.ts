/**
 * 排阵计算器上选了什么：哪个花系，要哪几种花色，先顾哪种，地形什么样（`FlowerSettings`）。它留在这台设备上，几个账号共用。这一次试着改的
 * 株数、浇水次数和手绘的花位（`FlowerTrial`）不存，页面开着时由页面拿着。两样合起来是一次排阵（`FlowerPlan`）。
 *
 * 这里只算，怎么存在 `flowerPlanStore.ts`；照着它和手头的花，该拿什么去问求解器，在 `layoutInputs.ts`。
 */
import {
  CUSTOM_GARDEN_MAX_SIZE, exceedsPlacementLimit, MAX_PLACEMENT_SIDE, CUSTOM_GARDEN_MIN_SIZE, padSnapshotForManualLayout, validSnapshot,
  type FlowerPlantCell, type GardenSnapshot, type SpaceMode, type BoundaryMode,
} from '@/catalog/flowerGarden';
import {
  getFamilyRecipes, selectedFlowerRecipes, trialRecipe, flowerRoutes, getMultiRecipeTopology, FLOWER_FAMILIES,
  type FlowerColorId, type FlowerFamilyId,
} from '@/catalog/flowerHybrid';
import type { QuantityMode, SolveObjective, SolveMultiRecipeParams } from '@/catalog/flowerLayout';
import {
  DEFAULT_BREEDING_MODEL, isBreedingModel, MODEL_DEFAULT_BASE_RATE_PCT, QUALITY_GRADE_NAMES, type BreedingModel,
} from '@/catalog/flowerYield';
import { getFlowerDetails } from '@/catalog/handbookFlowers';

/** 「数量上限」能设到多少 */
export const MIN_MAX_FLOWER_COUNT = 4;
export const MAX_MAX_FLOWER_COUNT = 999;

export type TargetPriority = 'balanced' | 'quality' | 'custom';

interface FlowerSelection {
  // 每个花系的产物花色唯一，保存它可以避免配方表调整顺序后 ID 失效。
  activeTargets: FlowerColorId[];
  trialRoute?: string;
  priorityMode: TargetPriority;
  customOrder: FlowerColorId[];
}

/** 存着的。`simFamily` 是正在排的花系，别的花系上次选了什么在 `otherFamilies` 里 */
export interface FlowerSettings extends FlowerSelection {
  simFamily: FlowerFamilyId;
  otherFamilies: Partial<Record<FlowerFamilyId, FlowerSelection>>;
  /** 按哪个杂交模型算 */
  breedingModel: BreedingModel;
  objective: SolveObjective;
  spaceMode: SpaceMode;
  customRows: number;
  customCols: number;
  customObstacles: boolean[];
  boundaryMode: BoundaryMode;
}

/** 只在这一次用的。`colorCounts` 只有改过的花色，没改的照手头的数；`manualCells` 是手绘的花位，没有手绘时是 null */
export interface FlowerTrial {
  quantityMode: QuantityMode;
  colorCounts: Partial<Record<FlowerColorId, number>>;
  totalCount: number;
  strictNoByproduct: boolean;
  guestWaterCount: number;
  npcWaterCount: number;
  baseRatePct: number;
  customTool: 'obstacle' | 'plant';
  brushColor: FlowerColorId | null;
  manualCells: Array<FlowerPlantCell | null> | null;
}

export interface FlowerPlan extends FlowerSettings, FlowerTrial {}

/** 只保存配方、优先级、杂交模型和地形。库存从看板读取，试算和手动摆花仅在本次使用。 */
export function flowerPlanSettings({
  simFamily, activeTargets, trialRoute, priorityMode, customOrder, otherFamilies, breedingModel, objective,
  spaceMode, customRows, customCols, customObstacles, boundaryMode,
}: FlowerSettings): FlowerSettings {
  return {
    simFamily, activeTargets, trialRoute, priorityMode, customOrder, otherFamilies, breedingModel, objective,
    spaceMode, customRows, customCols, customObstacles, boundaryMode,
  };
}

/** 其余的只在这一次用 */
export function flowerPlanTrial({
  quantityMode, colorCounts, totalCount, strictNoByproduct, guestWaterCount, npcWaterCount, baseRatePct,
  customTool, brushColor, manualCells,
}: FlowerTrial): FlowerTrial {
  return {
    quantityMode, colorCounts, totalCount, strictNoByproduct, guestWaterCount, npcWaterCount, baseRatePct,
    customTool, brushColor, manualCells,
  };
}

/** 连在一起才说得通的几项。两个窗口各改其中一项，拼出来的谁也没有选过：一边改行、一边改列，格子数就对不上，整份都读不出来 */
const TOGETHER: readonly (readonly (keyof FlowerSettings)[])[] = [
  ['simFamily', 'activeTargets', 'trialRoute', 'priorityMode', 'customOrder', 'otherFamilies'],
  ['customRows', 'customCols', 'customObstacles'],
];

/** 一次排阵改了设置里的哪几项，和要跟着它们一起存的 */
export function changedSettings(before: FlowerSettings, after: FlowerSettings): Partial<FlowerSettings> {
  const settings = flowerPlanSettings(after);
  const changed = (Object.keys(settings) as (keyof FlowerSettings)[]).filter((name) => settings[name] !== before[name]);
  const saved = new Set(changed.flatMap((name) => TOGETHER.find((group) => group.includes(name)) ?? [name]));
  return Object.fromEntries([...saved].map((name) => [name, settings[name]])) as Partial<FlowerSettings>;
}

function familySettings(family: FlowerFamilyId, saved?: FlowerSelection | null): FlowerSelection & Pick<FlowerSettings, 'simFamily'> {
  const [first] = getFamilyRecipes(family);
  return {
    simFamily: family,
    ...(saved ?? { activeTargets: first ? [first.result] : [], priorityMode: 'quality', customOrder: [] }),
  };
}

/** 换到这个花系时画笔先拿哪种花 */
const firstBrush = ({ simFamily, activeTargets }: Pick<FlowerSettings, 'simFamily' | 'activeTargets'>) =>
  selectedFlowerRecipes(getFamilyRecipes(simFamily), activeTargets)[0]?.parentA ?? null;

/** 切离工作台只清除试算和摆花，防串色及浇水参数保留到本次使用结束。 */
export function defaultFlowerTrial(brushColor: FlowerColorId | null) {
  return {
    quantityMode: 'fixed_pair' as const,
    colorCounts: {},
    totalCount: 10,
    customTool: 'obstacle' as const,
    brushColor,
    manualCells: null,
  };
}

/** 刚打开工作台时的试算：好友浇满 4 次水，基础概率照所选模型的实测值 */
export const newFlowerTrial = (settings: FlowerSettings): FlowerTrial => ({
  ...defaultFlowerTrial(firstBrush(settings)), strictNoByproduct: false, guestWaterCount: 4, npcWaterCount: 0,
  baseRatePct: MODEL_DEFAULT_BASE_RATE_PCT[settings.breedingModel],
});

/** 换一个杂交模型，基础概率跟着换成它的实测值，浇水和手绘的花位不变 */
export const switchBreedingModel = (breedingModel: BreedingModel): Pick<FlowerPlan, 'breedingModel' | 'baseRatePct'> => ({
  breedingModel, baseRatePct: MODEL_DEFAULT_BASE_RATE_PCT[breedingModel],
});

/**
 * 一次试算在现在的设置上还算数的部分。它是照着那时的设置填的（`madeFor`），别的窗口可能换过：模型不同了，基础概率照新的；花系不同了，株数和
 * 画笔重来；地形大小不同了，手绘的花位不算数。
 */
export function trialOn(settings: FlowerSettings, made: FlowerTrial, madeFor: FlowerSettings): FlowerTrial {
  const trial = settings.breedingModel === madeFor.breedingModel ? made : { ...made, ...switchBreedingModel(settings.breedingModel) };
  if (settings.simFamily !== madeFor.simFamily) return { ...trial, ...defaultFlowerTrial(firstBrush(settings)) };
  const sameBed = (['spaceMode', 'customRows', 'customCols'] as const).every((part) => settings[part] === madeFor[part]);
  return sameBed || !trial.manualCells ? trial : { ...trial, manualCells: null };
}

export function defaultFlowerSettings(): FlowerSettings {
  return {
    ...familySettings('moon_rose'),
    otherFamilies: {},
    breedingModel: DEFAULT_BREEDING_MODEL,
    objective: 'max_expected',
    spaceMode: 'unbounded',
    customRows: 7,
    customCols: 7,
    customObstacles: new Array<boolean>(49).fill(false),
    boundaryMode: 'open_grass',
  };
}

/** 下拉切换时只交换花系的目标和优先级，数量从新花系的看板读取。 */
export function switchFlowerFamily(plan: FlowerPlan, family: FlowerFamilyId): FlowerPlan {
  if (family === plan.simFamily) return plan;
  const { [family]: saved, ...others } = plan.otherFamilies;
  const { activeTargets, trialRoute, priorityMode, customOrder } = plan;
  const settings = familySettings(family, saved);
  return {
    ...plan,
    trialRoute: undefined,
    ...settings,
    brushColor: firstBrush(settings),
    otherFamilies: { ...others, [plan.simFamily]: { activeTargets, priorityMode, customOrder, trialRoute } },
    quantityMode: 'fixed_pair',
    colorCounts: {},
    manualCells: null,
  };
}

/** 改手绘地形的大小：左上角对齐，还在里面的障碍和手绘的花留在原来的行列。大小没变时什么也不改 */
export function resizeGarden(plan: FlowerPlan, nextRows: number, nextCols: number): FlowerPlan {
  if (!Number.isInteger(nextRows) || !Number.isInteger(nextCols)) return plan;
  const { customRows, customCols, customObstacles, manualCells } = plan;
  const rows = Math.max(CUSTOM_GARDEN_MIN_SIZE, Math.min(CUSTOM_GARDEN_MAX_SIZE, nextRows));
  const cols = Math.max(CUSTOM_GARDEN_MIN_SIZE, Math.min(CUSTOM_GARDEN_MAX_SIZE, nextCols));
  if (rows === customRows && cols === customCols) return plan;
  const resized = <T>(cells: readonly T[], empty: T): T[] => {
    const next = new Array<T>(rows * cols).fill(empty);
    for (let y = 0; y < Math.min(rows, customRows); y++) {
      for (let x = 0; x < Math.min(cols, customCols); x++) {
        next[y * cols + x] = cells[y * customCols + x] ?? empty;
      }
    }
    return next;
  };
  return {
    ...plan, customRows: rows, customCols: cols,
    customObstacles: resized(customObstacles, false), manualCells: manualCells && resized(manualCells, null),
  };
}

/** 转入手动微调时原样复制花位。尽量保留外围草地，不把可摆放的阵型扩成超限画布。 */
export function customFlowerPlan(rows: number, cols: number, cells: readonly (FlowerPlantCell | null)[]) {
  if (cells.length !== rows * cols || Math.max(rows, cols) > CUSTOM_GARDEN_MAX_SIZE) return null;
  const limit = exceedsPlacementLimit(rows, cols) ? CUSTOM_GARDEN_MAX_SIZE : MAX_PLACEMENT_SIDE;
  const customRows = Math.min(limit, Math.max(5, rows + 2));
  const customCols = Math.min(limit, Math.max(5, cols + 2));
  const top = Math.floor((customRows - rows) / 2);
  const left = Math.floor((customCols - cols) / 2);
  const manualCells = new Array<FlowerPlantCell | null>(customRows * customCols).fill(null);
  cells.forEach((cell, i) => {
    manualCells[(Math.floor(i / cols) + top) * customCols + i % cols + left] = cell;
  });
  return {
    customRows, customCols, manualCells,
    customObstacles: new Array<boolean>(manualCells.length).fill(false),
    boundaryMode: 'open_grass', customTool: 'plant', spaceMode: 'custom',
  } satisfies Partial<FlowerPlan>;
}

/** 摆成存过的一块花田。历史记录、布局导入和裁边都先校验，再一次性换掉花系、目标与手绘地形；摆不成的是 null */
export function planFromGarden(plan: FlowerPlan, garden: GardenSnapshot): FlowerPlan | null {
  if (!validSnapshot(garden)) return null;
  const { rows, cols, family, targets, obstacles, cells, boundaryMode, trialRoute } = padSnapshotForManualLayout(garden);
  if (Math.max(rows, cols) > CUSTOM_GARDEN_MAX_SIZE || Math.min(rows, cols) < CUSTOM_GARDEN_MIN_SIZE) return null;
  const candidate = trialRecipe(trialRoute);
  if (trialRoute && (!candidate || family !== candidate.family || targets.length !== 1 ||
    targets[0] !== candidate.result)) return null;
  const catalog = candidate ? [candidate] : getFamilyRecipes(family);
  const selected = selectedFlowerRecipes(catalog, targets);
  if (selected.length !== targets.length || getMultiRecipeTopology(selected).kind === 'disconnected') return null;
  return {
    ...switchFlowerFamily(plan, family), customRows: rows, customCols: cols,
    boundaryMode, spaceMode: 'custom', customObstacles: obstacles,
    trialRoute: candidate?.id, activeTargets: targets,
    brushColor: selected[0].parentA, customTool: 'plant', colorCounts: {},
    manualCells: cells.map((color, i) => color && !obstacles[i] ? { family, color } : null),
  };
}

// 延迟求解期间仍显示上次的画布。行列互换时格数相同，但格子索引已改变。
export function canEditFlowerLayout(plan: FlowerPlan, solved: SolveMultiRecipeParams) {
  return plan.spaceMode === 'custom' && solved.spaceMode === 'custom' &&
    plan.customRows === solved.rows && plan.customCols === solved.cols && plan.simFamily === solved.family;
}

/** 同品质同权。自定义顺序只应用于当前目标，新增目标按品质排在已有目标之后。 */
export function getTargetPriority(
  family: FlowerFamilyId,
  targets: readonly FlowerColorId[],
  mode: TargetPriority,
  customOrder: readonly FlowerColorId[],
) {
  const ranks: Partial<Record<FlowerColorId, number>> = {};
  const ordered = [...targets];
  if (mode !== 'balanced') {
    for (const color of targets) {
      const quality = getFlowerDetails(family, color)?.quality ?? 'common';
      ranks[color] = Math.max(0, QUALITY_GRADE_NAMES.findIndex(name => name === quality));
    }
    ordered.sort((a, b) => ranks[b]! - ranks[a]!);
    if (mode === 'custom') {
      const index = (color: FlowerColorId) => {
        const i = customOrder.indexOf(color);
        return i < 0 ? customOrder.length : i;
      };
      ordered.sort((a, b) => index(a) - index(b));
      ordered.forEach((color, i) => { ranks[color] = ordered.length - i; });
    }
  }
  return { ordered, ranks };
}

const inRange = (n: number, min: number, max: number) => Number.isInteger(n) && n >= min && n <= max;

function readSelection(family: FlowerFamilyId, value?: FlowerSelection): FlowerSelection | null {
  if (!value || !Array.isArray(value.activeTargets) || !Array.isArray(value.customOrder) ||
      !['balanced', 'quality', 'custom'].includes(value.priorityMode)) return null;
  const recipes = getFamilyRecipes(family);
  const trial = trialRecipe(value.trialRoute);
  const routeRecipes = trial?.family === family ? flowerRoutes(family, trial.id) : recipes;
  const selected = selectedFlowerRecipes(routeRecipes, value.activeTargets);
  if (selected.length !== value.activeTargets.length || (recipes.length && !selected.length) ||
      getMultiRecipeTopology(selected).kind === 'disconnected') return null;
  return {
    activeTargets: value.activeTargets,
    trialRoute: family === trial?.family && value.activeTargets.length === 1 &&
      value.activeTargets[0] === trial.result ? trial.id : undefined,
    priorityMode: value.priorityMode,
    customOrder: value.customOrder.filter(color => recipes.some(r => r.result === color)),
  };
}

/** 设置，和上次是不是停在排阵计算器上 */
export interface SavedFlowerPlan {
  plan: FlowerSettings;
  showSimulator: boolean;
}

/** 兼容旧版完整排阵，但不再恢复其中的数量、布局或临时试算参数。以前存的没有写模型，照默认的。 */
export function readFlowerPlan(stored: unknown): SavedFlowerPlan {
  const fallback = { plan: defaultFlowerSettings(), showSimulator: false };
  const { plan, showSimulator } = Object(stored) as Partial<SavedFlowerPlan>;
  if (!plan || !FLOWER_FAMILIES.some(f => f.id === plan.simFamily)) return fallback;
  // 当前花系的配方失效时，只回退该花系，避免重新保存时抹掉其他花系。
  const current = readSelection(plan.simFamily, plan);
  const otherFamilies: FlowerSettings['otherFamilies'] = {};
  for (const { id } of FLOWER_FAMILIES) {
    if (id === plan.simFamily) continue;
    const saved = readSelection(id, plan.otherFamilies?.[id]);
    if (saved) otherFamilies[id] = saved;
  }

  const { customRows, customCols, customObstacles } = plan;
  const size = customRows * customCols;
  if (!inRange(customRows, CUSTOM_GARDEN_MIN_SIZE, CUSTOM_GARDEN_MAX_SIZE) ||
      !inRange(customCols, CUSTOM_GARDEN_MIN_SIZE, CUSTOM_GARDEN_MAX_SIZE) ||
      !Array.isArray(customObstacles) || customObstacles.length !== size ||
      !customObstacles.every(v => typeof v === 'boolean') ||
      !['unbounded', 'custom'].includes(plan.spaceMode) ||
      !['open_grass', 'walled'].includes(plan.boundaryMode) ||
      !['max_judgments', 'max_expected'].includes(plan.objective)) {
    return fallback;
  }

  return {
    plan: {
      ...flowerPlanSettings(plan), breedingModel: isBreedingModel(plan.breedingModel) ? plan.breedingModel : DEFAULT_BREEDING_MODEL,
      trialRoute: undefined, ...familySettings(plan.simFamily, current), otherFamilies,
    },
    showSimulator: showSimulator === true,
  };
}

/** 「数量上限」：每种试算到多少株，或者自动配比一共多少株 */
export const clampMaxFlowerCount = (count: number): number =>
  Math.max(MIN_MAX_FLOWER_COUNT, Math.min(MAX_MAX_FLOWER_COUNT, Math.trunc(count)));
