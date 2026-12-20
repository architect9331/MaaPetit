import { useEffect } from 'react';
import { useAppStore } from '@/stores/appStore';
import { invoke } from '@tauri-apps/api/core';
import { loggers } from '@/utils/logger';
import { applyTheme } from '@/themes';
import { isTauri, isValidWindowSize, getWindowSize, getWindowPosition } from '@/utils/windowUtils';
import { isWindowsOS } from '@/utils/paths';
import type { AppBindings } from './useAppBindings';

const log = loggers.app;

export function useWindowPreferences(bindings: AppBindings) {
  const { theme, interfaceMotionEnabled, setWindowSizeStore, setWindowPositionStore } = bindings;
  useEffect(() => {
    if (interfaceMotionEnabled) {
      delete document.documentElement.dataset.mpMotion;
    } else {
      document.documentElement.dataset.mpMotion = 'off';
    }
  }, [interfaceMotionEnabled]);

  // 主题变化时更新 DOM
  useEffect(() => {
    const syncBackground = () => {
      if (!isTauri() || !isWindowsOS()) return;
      const color = document.documentElement.style.getPropertyValue('--color-bg-canvas');
      if (color) {
        const dark = document.documentElement.classList.contains('dark');
        void invoke<boolean>('set_main_canvas', { color, dark }).then((enabled) => {
          if (enabled) document.documentElement.dataset.systemBackdrop = 'mica';
          else delete document.documentElement.dataset.systemBackdrop;
        }).catch(err => log.warn('同步窗口背景色失败:', err));
      }
    };
    syncBackground();
    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    const handleSystemThemeChange = (e: MediaQueryListEvent) => {
      if (theme === 'system') {
        const mode = e.matches ? 'dark' : 'light';
        const { accentColor } = useAppStore.getState();
        applyTheme(mode, accentColor);
        syncBackground();
      }
    };
    mediaQuery.addEventListener('change', handleSystemThemeChange);
    return () => {
      mediaQuery.removeEventListener('change', handleSystemThemeChange);
    };
  }, [theme]);

  // 监听窗口大小和位置变化
  useEffect(() => {
    if (!isTauri()) return;

    let unlistenResize: (() => void) | null = null;
    let unlistenMove: (() => void) | null = null;
    let resizeTimeout: ReturnType<typeof setTimeout> | null = null;
    let moveTimeout: ReturnType<typeof setTimeout> | null = null;

    const setupListener = async () => {
      try {
        const { getCurrentWindow } = await import('@tauri-apps/api/window');
        const currentWindow = getCurrentWindow();

        unlistenResize = await currentWindow.onResized(async () => {
          if (resizeTimeout) {
            clearTimeout(resizeTimeout);
          }
          resizeTimeout = setTimeout(async () => {
            // 最大化时不保存大小
            const isMaximized = await currentWindow.isMaximized();
            if (isMaximized) return;

            const size = await getWindowSize();
            if (size && isValidWindowSize(size.width, size.height)) {
              setWindowSizeStore(size);
            }
          }, 500);
        });

        unlistenMove = await currentWindow.onMoved(async () => {
          if (moveTimeout) {
            clearTimeout(moveTimeout);
          }
          moveTimeout = setTimeout(async () => {
            // 最大化时不保存位置
            const isMaximized = await currentWindow.isMaximized();
            if (isMaximized) return;

            const position = await getWindowPosition();
            if (position) {
              setWindowPositionStore(position);
            }
          }, 500);
        });
      } catch (err) {
        log.warn('监听窗口大小/位置变化失败:', err);
      }
    };

    setupListener();

    return () => {
      if (unlistenResize) {
        unlistenResize();
      }
      if (unlistenMove) {
        unlistenMove();
      }
      if (resizeTimeout) {
        clearTimeout(resizeTimeout);
      }
      if (moveTimeout) {
        clearTimeout(moveTimeout);
      }
    };
  }, [setWindowSizeStore, setWindowPositionStore]);
}
