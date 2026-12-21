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
import { isTauri, isWindowsOS } from '@/utils/paths';

const INSTANCE_ID = 'maapetit-cuisine-scan';

// Load the toast library lazily so that importing the workbench stays cheap.
function notifyToast(kind: 'success' | 'error', message: string): void {
  void import('sonner').then(({ toast }) => {
    toast[kind](message);
  });
}

/**
 * Which workbench run is going: the inventory scan (free cooking list), the recipe scan
 * (烹饪台菜谱) or auto-cooking a workbench plan. Only one runs at a time.
 */
export type CuisineScanKind = 'inventory' | 'recipes' | 'autoCook';

interface CuisineScanState {
  active: AbortController | null;
  kind: CuisineScanKind | null;
  /** Stop was asked for and the agent is winding down: the stop button takes no more clicks. */
  stopping: boolean;
  message: string;
  /** The scan the message belongs to, so each button shows only its own result. */
  messageKind: CuisineScanKind | null;
}

export const useCuisineScan = create<CuisineScanState>(() => ({
  active: null,
  kind: null,
  stopping: false,
  message: '',
  messageKind: null,
}));

/** The scan drives the Windows game window, so only the Windows desktop client can start it. */
export function cuisineScanAvailable(): boolean {
  return isTauri() && isWindowsOS();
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
    taskName: 'auto_cook_next',
    entry: 'MaaPetit_AutoCookNext',
    label: 'cookingWorkbench.autoCookStart',
    running: 'cookingWorkbench.autoCookRunning',
    done: 'cookingWorkbench.autoCookDone',
  },
};

async function startScan(kind: CuisineScanKind, params: Record<string, unknown> = {}): Promise<void> {
  if (useCuisineScan.getState().active || !cuisineScanAvailable()) return;
  const scan = SCANS[kind];
  const active = new AbortController();
  let started = false;
  let reloaded = false;
  useCuisineScan.setState({ active, kind, stopping: false, message: i18n.t(scan.running), messageKind: kind });
  document.addEventListener('mxu-stop-tasks', stopCuisineScan);
  try {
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
    const { runWorkbenchTask } = await import('./workbenchTask');
    started = true;
    await runWorkbenchTask({
      instanceId: INSTANCE_ID,
      taskName: scan.taskName,
      label: i18n.t(scan.label),
      entry: scan.entry,
      params,
      signal: active.signal,
      onSuccess: async () => {
        reloaded = true;
        await showCurrentAccount();
        const message = i18n.t(scan.done);
        useCuisineScan.setState({ message });
        notifyToast('success', message);
      },
      onError: (message, aborted) => {
        useCuisineScan.setState({ message: aborted ? '' : message });
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    useCuisineScan.setState({ message });
    notifyToast('error', message);
  } finally {
    document.removeEventListener('mxu-stop-tasks', stopCuisineScan);
    useCuisineScan.setState({ active: null, kind: null, stopping: false });
    // 停止或出错时，智能体已经写进记录的（比如探索成功的菜）也要显示出来；看的账号不变
    if (started && !reloaded) await useCuisineRecordStore.getState().load().catch(() => undefined);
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
