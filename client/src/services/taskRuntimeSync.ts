import { useAppStore } from '@/stores/appStore';
import { maaService } from '@/services/maaService';

// 事件刷新、配置同步和启动失败后的恢复共用序号，避免旧快照覆盖新队列。
let sequence = 0;
let pendingRunningSync = false;

export async function refreshBackendStates(syncRunning: boolean): Promise<boolean> {
  if (syncRunning) pendingRunningSync = true;
  const seq = ++sequence;
  let snapshot = await maaService.getAllStates();
  // 启动时界面会先标记为运行中。短暂断线后重试一次，但不能抢占更新的刷新。
  if (!snapshot && syncRunning && seq === sequence) {
    await new Promise((resolve) => setTimeout(resolve, 300));
    if (seq !== sequence) return false;
    snapshot = await maaService.getAllStates();
  }
  if (seq !== sequence || !snapshot) return false;
  useAppStore.getState().restoreBackendStates(snapshot, { skipRunningState: !pendingRunningSync });
  pendingRunningSync = false;
  return true;
}

/** 后端负责回收本次启动的 Agent；前端只能同步状态，不能按实例 ID 停止另一轮。 */
export async function reconcileStartError(instanceId: string, cancelled: boolean): Promise<void> {
  if (!(await refreshBackendStates(true))) return;
  const state = useAppStore.getState();
  if (state.instances.some((instance) => instance.id === instanceId && instance.isRunning)) return;
  state.setInstanceCurrentTaskId(instanceId, null);
  state.clearScheduleExecution(instanceId);
  if (!cancelled) state.setInstanceTaskStatus(instanceId, 'Failed');
}

/** 只有整批成功时才保证与请求顺序一一对应。部分成功时必须使用后端映射。 */
export async function registerSubmittedTaskNames(
  instanceId: string,
  ids: number[],
  names: ReadonlyMap<string, string>,
): Promise<void> {
  const { registerTaskIdName } = useAppStore.getState();
  if (ids.length === names.size) {
    const ordered = [...names.values()];
    ids.forEach((id, index) => registerTaskIdName(id, ordered[index]));
    return;
  }
  const snapshot = await maaService.getAllStates();
  const mappings = snapshot?.instances[instanceId]?.taskRunState.mappings;
  if (!mappings) return; // 不猜名称，回调记录器可在状态同步后从映射解析。
  for (const id of ids) {
    const name = names.get(mappings[id]);
    if (name) registerTaskIdName(id, name);
  }
}
