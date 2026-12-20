import { useEffect } from 'react';
import { useAppStore } from '@/stores/appStore';
import { loggers } from '@/utils/logger';
import { isTauri } from '@/utils/windowUtils';

const log = loggers.app;

export function useTrayCommands() {
  // 监听托盘菜单事件（开始/停止任务）
  useEffect(() => {
    if (!isTauri()) return;

    let unlistenStart: (() => void) | null = null;
    let unlistenStop: (() => void) | null = null;
    let unlistenRestore: (() => void) | null = null;
    const setupTrayListeners = async () => {
      try {
        const { listen } = await import('@tauri-apps/api/event');

        unlistenRestore = await listen('tray-restore-clicks', () => {
          useAppStore.getState().setWindowPin({ clickThrough: false });
        });

        unlistenStart = await listen('tray-start-tasks', () => {
          log.info('收到托盘开始任务事件');
          document.dispatchEvent(
            new CustomEvent('mxu-start-tasks', { detail: { source: 'tray' } }),
          );
        });

        unlistenStop = await listen('tray-stop-tasks', () => {
          log.info('收到托盘停止任务事件');
          document.dispatchEvent(new CustomEvent('mxu-stop-tasks', { detail: { source: 'tray' } }));
        });

        log.info('托盘事件监听已注册');
      } catch (err) {
        log.warn('注册托盘事件监听失败:', err);
      }
    };

    setupTrayListeners();

    return () => {
      if (unlistenStart) unlistenStart();
      unlistenStop?.();
      unlistenRestore?.();
    };
  }, []);
}
