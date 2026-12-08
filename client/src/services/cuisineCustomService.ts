/**
 * 料理工作台「自定义槽位材料」用户级持久化。
 *
 * 存储位置：应用数据目录 `config/cuisine-custom.json`（Tauri 环境，随 plugin-fs 读写；
 * 该目录在自动更新 / 发布打包时被排除，用户自定义不会被冲掉）。
 * 非 Tauri 环境降级 localStorage；均失败时退化为内存态并打日志。
 *
 * 语义：只保存被自定义过的菜品；某菜品全部槽位回到「不指定」后即整项删除。
 */

import { loggers } from '@/utils/logger';
import { getConfigDir, isTauri, joinPath } from '@/utils/paths';
import { getSlotCandidateMaterials } from '@/utils/materialPrices';
import {
  CUISINE_RECIPES,
  type RecipeSlotSelections,
  type SlotSelections,
} from '@/utils/cuisineRecipes';

const log = loggers.app;

const CUSTOM_FILE = 'cuisine-custom.json';
const LOCAL_STORAGE_KEY = 'maapetit-cuisine-custom-v1';
const SAVE_DEBOUNCE_MS = 300;

export interface CuisineCustomData {
  version: 1;
  /** 菜谱 id -> 槽位下标（字符串键）-> 材料 id */
  dishes: RecipeSlotSelections;
}

export const EMPTY_CUISINE_CUSTOM: CuisineCustomData = { version: 1, dishes: {} };

const RECIPE_BY_ID = new Map(CUISINE_RECIPES.map((r) => [r.id, r]));
const SLOT_CANDIDATE_IDS = new Map<string, Set<number>>();

function slotCandidateIds(recipeId: string, slotIndex: number): Set<number> | null {
  const key = `${recipeId}#${slotIndex}`;
  let cached = SLOT_CANDIDATE_IDS.get(key);
  if (cached === undefined) {
    const recipe = RECIPE_BY_ID.get(recipeId);
    const slot = recipe?.ingredients[slotIndex];
    if (!recipe || !slot) return null;
    cached = new Set(getSlotCandidateMaterials(slot).map((m) => m.id));
    SLOT_CANDIDATE_IDS.set(key, cached);
  }
  return cached;
}

/** 应用一次槽位选择：materialId 为 null 表示回到「不指定」；菜品全部槽位回到不指定后删除该项 */
export function applySlotSelection(
  data: CuisineCustomData,
  recipeId: string,
  slotIndex: number,
  materialId: number | null,
): CuisineCustomData {
  const prevSlots = data.dishes[recipeId] ?? {};
  let nextSlots: SlotSelections;
  if (materialId === null) {
    const { [String(slotIndex)]: _removed, ...rest } = prevSlots;
    nextSlots = rest;
  } else {
    nextSlots = { ...prevSlots, [String(slotIndex)]: materialId };
  }
  const hasSelection = Object.keys(nextSlots).length > 0;
  if (!hasSelection) {
    if (!(recipeId in data.dishes)) return data;
    const { [recipeId]: _removed, ...restDishes } = data.dishes;
    return { version: 1, dishes: restDishes };
  }
  return { version: 1, dishes: { ...data.dishes, [recipeId]: nextSlots } };
}

/**
 * 加载后清理：剔除未知菜谱、无固定槽位菜谱、越界槽位下标、
 * 以及不在该槽候选集内的材料 id（数据版本更新后失效的自定义）。
 */
export function sanitizeCuisineCustom(data: CuisineCustomData | null | undefined): CuisineCustomData {
  if (
    !data ||
    typeof data !== 'object' ||
    data.version !== 1 ||
    !data.dishes ||
    typeof data.dishes !== 'object'
  ) {
    return { ...EMPTY_CUISINE_CUSTOM };
  }
  const dishes: RecipeSlotSelections = {};
  for (const [recipeId, slots] of Object.entries(data.dishes)) {
    const recipe = RECIPE_BY_ID.get(recipeId);
    if (!recipe || recipe.ingredients.length === 0 || !slots || typeof slots !== 'object') continue;
    const kept: SlotSelections = {};
    for (const [slotKey, materialId] of Object.entries(slots)) {
      const slotIndex = Number(slotKey);
      if (!Number.isInteger(slotIndex) || slotIndex < 0 || slotIndex >= recipe.ingredients.length) {
        continue;
      }
      if (typeof materialId !== 'number' || !Number.isInteger(materialId)) continue;
      const candidates = slotCandidateIds(recipeId, slotIndex);
      if (!candidates || !candidates.has(materialId)) continue;
      kept[String(slotIndex)] = materialId;
    }
    if (Object.keys(kept).length > 0) dishes[recipeId] = kept;
  }
  return { version: 1, dishes };
}

/** 读取用户自定义（文件缺失 / 损坏时回退空数据） */
export async function loadCuisineCustom(): Promise<CuisineCustomData> {
  let raw: string | null = null;
  try {
    if (isTauri()) {
      const { readTextFile, exists } = await import('@tauri-apps/plugin-fs');
      const path = joinPath(await getConfigDir(), CUSTOM_FILE);
      if (await exists(path)) {
        raw = await readTextFile(path);
      }
    } else if (typeof localStorage !== 'undefined') {
      raw = localStorage.getItem(LOCAL_STORAGE_KEY);
    }
  } catch (err) {
    log.warn('读取料理自定义配置失败:', err);
    return { ...EMPTY_CUISINE_CUSTOM };
  }
  if (!raw) return { ...EMPTY_CUISINE_CUSTOM };
  try {
    return sanitizeCuisineCustom(JSON.parse(raw) as CuisineCustomData);
  } catch (err) {
    log.warn('解析料理自定义配置失败:', err);
    return { ...EMPTY_CUISINE_CUSTOM };
  }
}

async function writeCuisineCustom(data: CuisineCustomData): Promise<void> {
  if (isTauri()) {
    const { writeTextFile, mkdir } = await import('@tauri-apps/plugin-fs');
    const dir = await getConfigDir();
    await mkdir(dir, { recursive: true });
    await writeTextFile(joinPath(dir, CUSTOM_FILE), JSON.stringify(data, null, 2));
  } else if (typeof localStorage !== 'undefined') {
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(data));
  }
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
let pendingSave: CuisineCustomData | null = null;

/** 防抖落盘（300ms）；写失败仅打日志，不中断界面 */
export function scheduleSaveCuisineCustom(data: CuisineCustomData): void {
  pendingSave = data;
  if (saveTimer !== null) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    const snapshot = pendingSave;
    pendingSave = null;
    if (!snapshot) return;
    writeCuisineCustom(snapshot).catch((err) => {
      log.warn('保存料理自定义配置失败:', err);
    });
  }, SAVE_DEBOUNCE_MS);
}

/** 供测试与调试：清空防抖队列 */
export function flushPendingSaveForTest(): void {
  if (saveTimer !== null) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  pendingSave = null;
}
