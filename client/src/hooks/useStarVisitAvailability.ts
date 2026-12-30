import { useMemo } from 'react';
import { getStarVisitAvailability, useStarVisitStore, type StarVisitAvailability } from '@/services/starVisitService';
import { useAppStore } from '@/stores/appStore';
import { isTauri } from '@/utils/paths';

/** 现在能不能「一键前往」，不能时是为什么（例如网页端、别的任务在跑） */
export function useStarVisitAvailability(): StarVisitAvailability {
  const isDesktopRuntime = isTauri();
  const backendOS = useAppStore((state) => state.backendOS);
  const projectInterface = useAppStore((state) => state.projectInterface);
  const hasRunningInstance = useAppStore((state) => state.instances.some((inst) => inst.isRunning));
  const preferredControllerName = useAppStore((state) => {
    const active = state.instances.find((inst) => inst.id === state.activeInstanceId);
    return (state.activeInstanceId ? state.selectedController[state.activeInstanceId] : undefined) || active?.controllerName;
  });
  const visitPhase = useStarVisitStore((state) => state.phase);
  return useMemo(
    () => getStarVisitAvailability({
      isDesktopRuntime, backendOS, projectInterface, preferredControllerName, hasRunningInstance, visitPhase,
    }),
    [isDesktopRuntime, backendOS, projectInterface, preferredControllerName, hasRunningInstance, visitPhase],
  );
}
