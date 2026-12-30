import { useEffect, useRef, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { useAppStore } from '@/stores/appStore';
import { loggers } from '@/utils/logger';
import type { Instance } from '@/types/interface';
import type { TaskStartHandler, AutoConnectPhase } from '@/services/taskStartService';
import { starVisitBusy, stopStarVisit } from '@/services/starVisitService';

const log = loggers.task;

interface ToolbarHotkeysOptions {
  instance: Instance | null;
  isStopping: boolean;
  preActionControlledInstanceIdRef: RefObject<string | null>;
  startTasksForInstance: TaskStartHandler;
  setAutoConnectPhase: (phase: AutoConnectPhase) => void;
  performStop: (instanceId: string) => Promise<boolean>;
}

export function useToolbarHotkeys({
  instance,
  isStopping,
  preActionControlledInstanceIdRef,
  startTasksForInstance,
  setAutoConnectPhase,
  performStop,
}: ToolbarHotkeysOptions) {
  const addLog = useAppStore((state) => state.addLog);
  const { t } = useTranslation();
  // 快捷键始终读取最新的手动启动处理器。
  const hotkeyStartRef = useRef<typeof startTasksForInstance>(startTasksForInstance);
  hotkeyStartRef.current = startTasksForInstance;

  const addLogRef = useRef(addLog);
  addLogRef.current = addLog;

  const tRef = useRef(t);
  tRef.current = t;

  const hotkeyStartingRef = useRef(false);

  // 监听来自 App 的全局快捷键事件：F10 开始任务，F11 结束任务
  useEffect(() => {
    const handleStartTasks = async (evt: Event) => {
      const detail = (evt as CustomEvent | undefined)?.detail as
        | { source?: string; combo?: string; onSettled?: (started: boolean) => void }
        | undefined;
      const isHotkey = detail?.source === 'hotkey' || detail?.source === 'global-hotkey';
      let settled = false;
      const notifySettled = (started: boolean) => {
        if (settled) return;
        settled = true;
        detail?.onSettled?.(started);
      };

      if (hotkeyStartingRef.current) {
        notifySettled(false);
        return;
      }
      const currentInstance = useAppStore.getState().getActiveInstance();
      if (!currentInstance) {
        notifySettled(false);
        return;
      }

      const combo = detail?.combo || '';
      const currentAddLog = addLogRef.current;
      const currentT = tRef.current;
      if (isHotkey) {
        currentAddLog(currentInstance.id, {
          type: 'info',
          message: currentT('logs.messages.hotkeyDetected', {
            combo,
            action: currentT('logs.messages.hotkeyActionStart'),
          }),
        });
      }

      // 直接使用从 store 获取的最新 instance 和最新启动闭包，避免闭包捕获旧状态
      hotkeyStartingRef.current = true;
      try {
        const outcome = await hotkeyStartRef.current(currentInstance, {
          onPhaseChange: setAutoConnectPhase,
        });
        if (isHotkey && outcome === 'started') {
          currentAddLog(currentInstance.id, {
            type: 'success',
            message: currentT('logs.messages.hotkeyStartSuccess'),
          });
        }
        notifySettled(outcome === 'started');
      } finally {
        hotkeyStartingRef.current = false;
        notifySettled(false);
      }
    };

    const handleStopTasks = async (evt: Event) => {
      const storeState = useAppStore.getState();
      const runningInstance =
        storeState.instances.find((i) => i.isRunning) ||
        (preActionControlledInstanceIdRef.current
          ? storeState.instances.find((i) => i.id === preActionControlledInstanceIdRef.current)
          : undefined);
      if (!runningInstance) {
        if (starVisitBusy()) {
          stopStarVisit();
        }
        return;
      }
      if (isStopping) return;

      const detail = (evt as CustomEvent | undefined)?.detail as
        | { source?: string; combo?: string }
        | undefined;
      const combo = detail?.combo || '';
      const currentAddLog = addLogRef.current;
      const currentT = tRef.current;
      currentAddLog(runningInstance.id, {
        type: 'info',
        message: currentT('logs.messages.hotkeyDetected', {
          combo,
          action: currentT('logs.messages.hotkeyActionStop'),
        }),
      });

      try {
        const stopped = await performStop(runningInstance.id);

        if (stopped) {
          currentAddLog(runningInstance.id, {
            type: 'success',
            message: currentT('logs.messages.hotkeyStopSuccess'),
          });
        } else {
          currentAddLog(runningInstance.id, {
            type: 'warning',
            message: currentT('logs.messages.hotkeyStopPending'),
          });
        }
      } catch (err) {
        log.error('停止任务失败:', err);
        currentAddLog(runningInstance.id, {
          type: 'error',
          message: currentT('logs.messages.hotkeyStopFailed'),
        });
      }
    };

    document.addEventListener('mxu-start-tasks', handleStartTasks);
    document.addEventListener('mxu-stop-tasks', handleStopTasks);

    return () => {
      document.removeEventListener('mxu-start-tasks', handleStartTasks);
      document.removeEventListener('mxu-stop-tasks', handleStopTasks);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [instance?.id, instance?.isRunning, isStopping]);
}
