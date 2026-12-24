/**
 * Start the agent's cooking scans from the workbench, without touching the user's task queue.
 *
 * The scan writes the account's cooking record itself (`config/cuisine/`); when it
 * finishes the workbench follows the game's current account again and reloads it, so the
 * new counts show even if another account was picked by hand.
 */
import { create } from 'zustand';
import i18n from '@/i18n';
import { useCuisineRecordStore } from '@/stores/cuisineRecordStore';
import { parseDishScan, type DishScan, type Policy } from '@/utils/dishPlan';
import { getConfigDir, joinPath, isTauri, isWindowsOS } from '@/utils/paths';

const INSTANCE_ID = 'maapetit-cuisine-scan';

// Load the toast library lazily so that importing the workbench stays cheap.
function notifyToast(kind: 'success' | 'error' | 'info', message: string): void {
  void import('sonner').then(({ toast }) => {
    toast[kind](message);
  });
}

/**
 * Which workbench run is going: the inventory scan (free cooking list), the recipe scan
 * (烹饪台菜谱) or auto-cooking a workbench plan. Only one runs at a time.
 */
export type CuisineScanKind = 'inventory' | 'recipes' | 'autoCook' | 'foodScan' | 'foodSelect';

interface DishDraft {
  mode: Policy['mode'];
  values: Record<Policy['mode'], string>;
  buff: boolean;
  miracle: boolean;
  edits: ReadonlyMap<string, number>;
}

interface CuisineScanState {
  draft: DishDraft;
  editPlan: (patch: Partial<DishDraft>) => void;
  food: DishScan | null;
  foodElapsedMs: number | null;
  active: AbortController | null;
  kind: CuisineScanKind | null;
  /** Stop was asked for and the agent is winding down: the stop button takes no more clicks. */
  stopping: boolean;
  message: string;
  /** The scan the message belongs to, so each button shows only its own result. */
  messageKind: CuisineScanKind | 'explore' | null;
}

export const useCuisineScan = create<CuisineScanState>((set) => ({
  draft: { mode: 'ratio', values: { ratio: '2', reserve: '5000' }, buff: false, miracle: false, edits: new Map() },
  editPlan: patch => set(state => {
    if (state.active) return state;
    return {
      draft: { ...state.draft, ...patch },
      // A previous preselection only describes the submitted plan.
      ...(state.messageKind === 'foodSelect' ? { messageKind: null, message: '' } : {}),
    };
  }),
  food: null,
  foodElapsedMs: null,
  active: null,
  kind: null,
  stopping: false,
  message: '',
  messageKind: null,
}));

const DISH_SETTINGS = 'maapetit.dishShop';

async function readFood(token?: string) {
  const { readTextFile } = await import('@tauri-apps/plugin-fs');
  const raw = await readTextFile(joinPath(await getConfigDir(), 'glenn-food.json'));
  return parseDishScan(raw, token);
}

// Keep the agent's file as the single copy of the inventory. Only the matching
// scan can inherit quantities, since slot numbers can change on every scan.
export async function restoreDishPlan() {
  const previous = useCuisineScan.getState();
  if (!dishScanAvailable() || previous.food || previous.active) return;
  const food = await readFood().catch(() => null);
  const current = useCuisineScan.getState();
  if (current.food || current.active || current.draft !== previous.draft) return;
  const draft = { ...current.draft };
  let foodElapsedMs: number | null = null;
  try {
    const saved = JSON.parse(localStorage.getItem(DISH_SETTINGS) ?? 'null');
    if (saved?.mode === 'ratio' || saved?.mode === 'reserve') draft.mode = saved.mode;
    if (typeof saved?.buff === 'boolean') draft.buff = saved.buff;
    if (typeof saved?.miracle === 'boolean') draft.miracle = saved.miracle;
    for (const mode of ['ratio', 'reserve'] as const) {
      const value = saved?.values?.[mode];
      if (typeof value === 'string' && value.trim() && Number.isFinite(+value) && +value >= 0) {
        draft.values = { ...draft.values, [mode]: value };
      }
    }
    if (food && saved?.scan === food.scan) {
      if (Number.isFinite(saved.elapsedMs) && saved.elapsedMs >= 0) foodElapsedMs = saved.elapsedMs;
      const edits = new Map<string, number>();
      for (const dish of food.dishes) {
        for (const price of new Set(dish.prices)) {
          const key = dish.slot + '/' + price;
          const count = saved.edits?.[key];
          if (Number.isSafeInteger(count) && count >= 0) edits.set(key, count);
        }
      }
      draft.edits = edits;
    }
  } catch { /* Storage may be unavailable. The scan is still usable. */ }
  useCuisineScan.setState({ food, draft, foodElapsedMs });
}

useCuisineScan.subscribe(({ draft, food, foodElapsedMs }, previous) => {
  if (!food || (previous.draft === draft && previous.foodElapsedMs === foodElapsedMs)) return;
  try {
    localStorage.setItem(DISH_SETTINGS, JSON.stringify({
      ...draft, edits: Object.fromEntries(draft.edits), scan: food.scan,
      elapsedMs: foodElapsedMs ?? undefined,
    }));
  } catch { /* A storage failure must not interrupt the shop task. */ }
});

/** The scan drives the game window on this computer, so only the desktop client can start it. */
export function cuisineScanAvailable(): boolean {
  return isTauri();
}

// The serving picker uses the Win32 foreground wheel under the pointer.
export function dishScanAvailable(): boolean {
  return cuisineScanAvailable() && isWindowsOS();
}

export function stopCuisineScan(): void {
  const { active, stopping } = useCuisineScan.getState();
  if (!active || stopping) return;
  useCuisineScan.setState({ stopping: true });
  active.abort();
}

/** The scan wrote the game's current account: follow it again, then reload. */
async function showCurrentAccount(): Promise<void> {
  if (useCuisineRecordStore.getState().chosenKey !== null) useCuisineRecordStore.setState({ chosenKey: null });
  await useCuisineRecordStore.getState().load();
}

const SCANS: Record<CuisineScanKind, { taskName: string; entry: string; label: string; running: string; done: string }> = {
  foodScan: {
    taskName: 'glenn_food',
    entry: 'MaaPetit_GlennFood',
    label: 'dishShop.scan',
    running: 'dishShop.scanning',
    done: 'dishShop.scanned',
  },
  foodSelect: {
    taskName: 'glenn_food',
    entry: 'MaaPetit_GlennFood',
    label: 'dishShop.select',
    running: 'dishShop.selecting',
    done: 'dishShop.selected',
  },
  inventory: {
    taskName: 'cooking_inventory_scan_next',
    entry: 'MaaPetit_CookingInventoryScanNext',
    label: 'cookingWorkbench.inventoryScan',
    running: 'cookingWorkbench.inventoryScanRunning',
    done: 'cookingWorkbench.inventoryScanDone',
  },
  recipes: {
    taskName: 'cooking_recipe_scan_next',
    entry: 'MaaPetit_CookingRecipeScanNext',
    label: 'cookingWorkbench.syncStation',
    running: 'cookingWorkbench.syncStationRunning',
    done: 'cookingWorkbench.syncStationDone',
  },
  autoCook: {
    taskName: 'auto_cook',
    entry: 'MaaPetit_AutoCook',
    label: 'cookingWorkbench.autoCookStart',
    running: 'cookingWorkbench.autoCookRunning',
    done: 'cookingWorkbench.autoCookDone',
  },
};

async function startScan(kind: CuisineScanKind, params: Record<string, unknown> = {}): Promise<void> {
  const shop = kind === 'foodScan' || kind === 'foodSelect';
  if (useCuisineScan.getState().active || !(shop ? dishScanAvailable() : cuisineScanAvailable())) return;
  const exploring = kind === 'autoCook' && params.explore === true;
  const scan = exploring ? {
    ...SCANS.autoCook,
    label: 'cookingWorkbench.exploreStart',
    running: 'cookingWorkbench.exploreRunning',
    done: 'cookingWorkbench.exploreDone',
  } : SCANS[kind];
  const active = new AbortController();
  let unsubscribe: (() => void) | undefined;
  let startedRecordTask = false;
  let reloaded = false;
  useCuisineScan.setState({ active, kind, stopping: false, message: i18n.t(scan.running), messageKind: exploring ? 'explore' : kind });
  document.addEventListener('mxu-stop-tasks', stopCuisineScan);
  try {
    if (shop) {
      const { CUISINE_RECIPES, getRecipeName } = await import('@/utils/cuisineRecipes');
      const { EN_RECIPE_NAMES } = await import('@/utils/cuisineRecipesEn');
      const { localizedPackName } = await import('@/utils/handbook');
      params.request = crypto.randomUUID();
      params.names = Object.fromEntries(CUISINE_RECIPES.map(recipe => [
        recipe.id, [EN_RECIPE_NAMES[recipe.name], localizedPackName(recipe.name, 'zh-TW'), getRecipeName(recipe)],
      ]));
    }
    if (kind === 'inventory') {
      // 扫描前把万象收藏的最新收集情况写进料理记录，扫描用它缩小识别候选
      const { syncCollectedIngredients } = await import('./cuisineCollectedSync');
      await syncCollectedIngredients();
      if (active.signal.aborted) {
        // 同步收藏期间点了停止：不再启动扫描
        useCuisineScan.setState({ message: '' });
        return;
      }
    }
    let completed = false;
    if (shop) {
      const { maaService } = await import('@/services/maaService');
      unsubscribe = await maaService.onCallback((message, data, instanceId) => {
        if (message !== 'MaaPetit.Task.Progress' || instanceId !== INSTANCE_ID ||
            data.request !== params.request || !data.current || data.completed === undefined ||
            completed || active.signal.aborted || useCuisineScan.getState().active !== active) return;
        const counts = i18n.t('dishShop.progress', { slot: data.current, checked: data.completed });
        useCuisineScan.setState({ message: i18n.t(scan.running) + ' ' + counts });
      }).catch(() => undefined);
    }
    async function failureDetail() {
      const { readTextFile } = await import('@tauri-apps/plugin-fs');
      const path = joinPath(await getConfigDir(), 'glenn-food-error.json');
      const raw = await readTextFile(path).catch(() => '');
      if (!raw) return '';
      const state = JSON.parse(raw);
      return state?.request === params.request ? state.error : '';
    }
    const { runWorkbenchTask } = await import('./workbenchTask');
    startedRecordTask = !shop;
    await runWorkbenchTask({
      instanceId: INSTANCE_ID,
      taskName: scan.taskName,
      label: i18n.t(scan.label),
      entry: scan.entry,
      // The shop runs recognition in its own process. The host only dispatches actions.
      inference: shop ? 'cpu' : undefined,
      params,
      signal: active.signal,
      failureDetail: shop ? () => failureDetail().catch(() => '') : undefined,
      onSuccess: async () => {
        completed = true;
        if (kind === 'foodScan') {
          const food = await readFood(String(params.scan));
          useCuisineScan.setState(state => ({
            food, foodElapsedMs: null, draft: { ...state.draft, edits: new Map() },
          }));
        } else if (kind !== 'foodSelect') {
          reloaded = true;
          await showCurrentAccount();
        }
        const message = i18n.t(scan.done);
        useCuisineScan.setState({ message: kind === 'foodScan' ? '' : message });
        notifyToast('success', message);
      },
      onError: (message, aborted) => {
        completed = true;
        if (aborted && shop) notifyToast('info', i18n.t('dishShop.stopped'));
        useCuisineScan.setState({ message: aborted ? '' : message });
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    useCuisineScan.setState({ message });
    notifyToast('error', message);
  } finally {
    unsubscribe?.();
    document.removeEventListener('mxu-stop-tasks', stopCuisineScan);
    useCuisineScan.setState({ active: null, kind: null, stopping: false });
    // 停止或出错时，智能体已经写进记录的（比如探索成功的菜）也要显示出来；看的账号不变
    if (startedRecordTask && !reloaded) await useCuisineRecordStore.getState().load().catch(() => undefined);
  }
}

/** 扫描库存：自由烹饪的食材列表 */
export function startInventoryScan(): Promise<void> {
  return startScan('inventory');
}

/** 同步烹饪台：读取菜谱列表四个分类里每道菜的解锁状态和熟练度 */
export function startRecipeScan(): Promise<void> {
  return startScan('recipes');
}

/** 按工作台「自动做菜」页签的方案做菜；参数整份交给智能体，不读自动流里的选项 */
export function startAutoCook(params: Record<string, unknown>): Promise<void> {
  return startScan('autoCook', params);
}

export function scanDishes(scan: string = crypto.randomUUID()): Promise<void> {
  return startScan('foodScan', { scan });
}

export function selectDishes(scan: string, sell: Record<number, number[]>, reserve: number): Promise<void> {
  return startScan('foodSelect', { scan, sell, reserve });
}
