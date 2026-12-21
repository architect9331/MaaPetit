import { useExplorationStore } from '@/services/explorationService';
import { useState, useEffect } from 'react';
import { useAppStore } from '@/stores/appStore';
import { isDebugVersion } from '@/services/updateService';
import {
  checkForSilentUpdate,
  MANDATORY_AUTO_UPDATE_INTERVAL_MINUTES,
  scheduleAutoUpdateChecks,
  tryAutoInstallUpdate,
} from '@/services/silentUpdater';
import { isTauri } from '@/utils/windowUtils';
import type { AppBindings } from './useAppBindings';

export function useAutoInstallOnIdle(bindings: AppBindings) {
  const { projectInterface, loadingState } = bindings;
  const [updateStartupReady, setUpdateStartupReady] = useState(false);

  useEffect(() => {
    if (
      !updateStartupReady
      || loadingState !== 'success'
      || !isTauri()
      || import.meta.env.DEV
      || isDebugVersion(projectInterface?.version)
    ) {
      return;
    }

    return scheduleAutoUpdateChecks(
      () => checkForSilentUpdate(),
      MANDATORY_AUTO_UPDATE_INTERVAL_MINUTES,
    );
  }, [
    updateStartupReady,
    loadingState,
    projectInterface?.version,
  ]);

  // 监听任务 / 常驻辅助空闲与更新下载完成，空闲后自动安装并重启
  useEffect(() => {
    if (!isTauri() || import.meta.env.DEV || isDebugVersion(projectInterface?.version)) {
      return;
    }
    const unsubApp = useAppStore.subscribe((state, prev) => {
      const wasRunning = prev.instances.some((i) => i.isRunning);
      const nowRunning = state.instances.some((i) => i.isRunning);
      const downloadJustCompleted =
        prev.downloadStatus !== 'completed' && state.downloadStatus === 'completed';
      if ((wasRunning && !nowRunning) || downloadJustCompleted) {
        void tryAutoInstallUpdate();
      }
    });
    const unsubExploration = useExplorationStore.subscribe((state, prev) => {
      const wasBusy = prev.status === 'running' || prev.status === 'starting' || prev.status === 'stopping';
      const nowBusy = state.status === 'running' || state.status === 'starting' || state.status === 'stopping';
      if (wasBusy && !nowBusy) {
        void tryAutoInstallUpdate();
      }
    });
    // 兜底覆盖钓鱼/窗口保留等非 Store 繁忙态释放后的自动安装
    const idlePoll = window.setInterval(() => {
      const state = useAppStore.getState();
      if (state.downloadStatus === 'completed' && state.installStatus === 'idle') {
        void tryAutoInstallUpdate();
      }
    }, 3000);
    return () => {
      unsubApp();
      unsubExploration();
      window.clearInterval(idlePoll);
    };
  }, [projectInterface?.version]);
  return setUpdateStartupReady;
}
