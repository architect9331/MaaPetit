import { loggers } from '@/utils/logger';
import { useAppStore } from '@/stores/appStore';
import { maaService } from './maaService';

/** Never retarget a delayed stop to a replacement run. Poll only for callers
 * that must wait for release before starting another job or exiting. */
export async function stopInstanceTasks(instanceId: string, observedRun?: string): Promise<boolean> {
  const instance = useAppStore.getState().instances.find(item => item.id === instanceId);
  const run = observedRun ?? instance?.activeRunId;
  if (!run) return false;
  await maaService.stopTask(instanceId, run);
  const until = Date.now() + 11000;
  while (Date.now() < until) {
    const snapshot = await maaService.getAllStates().catch(error => {
      loggers.task.warn('读取停止状态失败', error);
      return null;
    });
    if (snapshot) {
      const current = snapshot.instances[instanceId];
      if (!current?.isRunning) return true;
      if (current.activeRun?.id !== run) return false;
    }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  return false;
}
