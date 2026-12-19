import { useCallback, useEffect, useMemo, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useShallow } from 'zustand/react/shallow';

import { isDebugMode } from '@/types/config';
import { getInterfaceLangKey } from '@/i18n';
import { resolveI18nText } from '@/services/contentResolver';
import { useExplorationStore } from '@/services/explorationService';
import { useAppStore } from '@/stores/appStore';
import { hasAgentExploration } from '@/types/exploration';
import { isTauri } from '@/utils/paths';
import { loggers } from '@/utils/logger';

/**
 * 仅在 Windows 桌面端且调试悬浮窗开启时挂载的活动桥接子组件：
 * - 监听副窗口交互回写事件；
 * - 通过 Zustand imperative subscribe 增量转发主窗口运行日志（既不在关闭时订阅，
 *   也不在开启时触发任何 React 组件重渲染）。
 */
function DebugOverlayActiveBridge() {
  const setDebugOverlay = useAppStore((state) => state.setDebugOverlay);
  const lastSeenLogIdsRef = useRef<Set<string>>(new Set());

  // 监听调试悬浮窗内的交互回写（拖动位置、点击抬头展开/收起、切换穿透锁定、明细日志过滤）
  useEffect(() => {
    let disposed = false;
    const unlisteners: Array<() => void> = [];

    void listen<{ position?: string; customX?: number; customY?: number }>(
      'debug-overlay-position-changed',
      (event) => {
        if (disposed || !event.payload) return;
        const { customX, customY } = event.payload;
        if (typeof customX === 'number' && typeof customY === 'number') {
          setDebugOverlay({
            position: 'custom',
            customX: Math.round(customX),
            customY: Math.round(customY),
          });
        }
      },
    ).then((fn) => {
      if (disposed) fn();
      else unlisteners.push(fn);
    });

    void listen<string>('debug-island-mode', ({ payload }) => {
      if (!disposed && isDebugMode(payload)) setDebugOverlay({ islandMode: payload });
    }).then(fn => {
      if (disposed) fn();
      else unlisteners.push(fn);
    });

    void listen<{ collapsed?: boolean }>('debug-overlay-collapsed-changed', (event) => {
      if (disposed || typeof event.payload?.collapsed !== 'boolean') return;
      setDebugOverlay({ collapsed: event.payload.collapsed });
    }).then((fn) => {
      if (disposed) fn();
      else unlisteners.push(fn);
    });

    void listen<{ clickThroughLocked?: boolean }>('debug-overlay-lock-changed', (event) => {
      if (disposed || typeof event.payload?.clickThroughLocked !== 'boolean') return;
      setDebugOverlay({ clickThroughLocked: event.payload.clickThroughLocked });
    }).then((fn) => {
      if (disposed) fn();
      else unlisteners.push(fn);
    });

    void listen<{ showDetailLogs?: boolean }>('debug-overlay-detail-changed', (event) => {
      if (disposed || typeof event.payload?.showDetailLogs !== 'boolean') return;
      setDebugOverlay({ showDetailLogs: event.payload.showDetailLogs });
    }).then((fn) => {
      if (disposed) fn();
      else unlisteners.push(fn);
    });

    return () => {
      disposed = true;
      unlisteners.forEach((fn) => fn());
    };
  }, [setDebugOverlay]);

  const islandTails = useRef(new Map<string, string>());
  const forwardLogsFromState = useCallback((state: ReturnType<typeof useAppStore.getState>) => {
    if (state.debugOverlay.island) {
      const tails = islandTails.current;
      for (const key of tails.keys()) {
        if (!state.instanceLogs[key]?.length) tails.delete(key);
      }
      for (const [instance, entries] of Object.entries(state.instanceLogs)) {
        if (!entries.length) continue;
        const tail = tails.get(instance);
        let first = entries.length;
        if (tail === undefined) {
          // Do not replay the entire persisted log on every window open.
          first = Math.max(0, entries.length - 12);
        } else {
          while (first > 0 && entries[first - 1].id !== tail) first--;
        }
        tails.set(instance, entries[entries.length - 1].id);
        for (let i = first; i < entries.length; i++) {
          const entry = entries[i];
          // Agent stdout/stderr are already captured directly at the event sink.
          if (entry.type === 'agent') continue;
          void invoke('push_debug_overlay_ui_log', { entry: {
            id: entry.id, instance, source: 'ui', level: entry.type,
            ts: entry.timestamp, task_id: entry.taskEvent?.taskId ?? entry.feedbackOrigin?.taskId,
            message: entry.message.slice(0, 1600), truncated: entry.message.length > 1600,
          } }).catch(err => loggers.app.warn('Debug HUD', err));
        }
      }
      return;
    }
    const activeInst =
      state.instances.find((i) => i.isRunning) ??
      state.instances.find((i) => i.id === state.activeInstanceId) ??
      state.instances[0];
    if (!activeInst) return;

    const instLogs = state.instanceLogs[activeInst.id] ?? [];
    const recent = instLogs.slice(-30);
    const seen = lastSeenLogIdsRef.current;

    // 首次开启时仅补发最近 12 条，其余记为已见
    if (seen.size === 0) {
      const seedStart = Math.max(0, recent.length - 12);
      recent.forEach((entry, idx) => {
        seen.add(entry.id);
        if (idx >= seedStart) {
          void invoke('push_debug_overlay_ui_log', {
            entry: {
              instance: activeInst.id,
              id: entry.id,
              ts:
                entry.timestamp instanceof Date
                  ? entry.timestamp.toISOString()
                  : String(entry.timestamp),
              level: entry.type,
              detail: false,
              message: entry.message,
              source: 'ui',
            },
          }).catch(() => {});
        }
      });
      return;
    }

    for (const entry of recent) {
      if (seen.has(entry.id)) continue;
      seen.add(entry.id);
      if (seen.size > 400) {
        const first = seen.values().next().value;
        if (first) seen.delete(first);
      }
      void invoke('push_debug_overlay_ui_log', {
        entry: {
          instance: activeInst.id,
          id: entry.id,
          ts:
            entry.timestamp instanceof Date
              ? entry.timestamp.toISOString()
              : String(entry.timestamp),
          level: entry.type,
          detail: false,
          message: entry.message,
          source: 'ui',
        },
      }).catch(() => {});
    }
  }, []);

  // 增量订阅主窗口运行日志；卸载时自动取消订阅并清空去重集
  useEffect(() => {
    const initial = useAppStore.getState();
    forwardLogsFromState(initial);

    let prevInstanceLogs = initial.instanceLogs;
    let prevActiveInstanceId = initial.activeInstanceId;
    let prevRunningInstanceId = initial.instances.find((i) => i.isRunning)?.id;

    const unsubscribe = useAppStore.subscribe((state) => {
      const runningId = state.instances.find((i) => i.isRunning)?.id;
      if (
        state.instanceLogs === prevInstanceLogs &&
        state.activeInstanceId === prevActiveInstanceId &&
        runningId === prevRunningInstanceId
      ) {
        return;
      }
      prevInstanceLogs = state.instanceLogs;
      prevActiveInstanceId = state.activeInstanceId;
      prevRunningInstanceId = runningId;
      forwardLogsFromState(state);
    });

    const seen = lastSeenLogIdsRef.current;
    return () => {
      unsubscribe();
      seen.clear();
    };
  }, [forwardLogsFromState]);

  return null;
}

/**
 * 独立的无界面同步桥接组件：
 * - 与 App 根组件隔离，绝不订阅 `instanceLogs`，避免关闭状态下因日志刷新触发主界面重渲染；
 * - 仅在 Windows 桌面端且调试悬浮窗开启时挂载 `DebugOverlayActiveBridge`。
 */
export function DebugOverlaySyncBridge({ ready }: { ready: boolean }) {
  const { debugOverlay, glassTheme, language, backendOS, anyInstanceRunning } = useAppStore(
    useShallow((state) => ({
      debugOverlay: state.debugOverlay,
      glassTheme: state.fishingOverlay.enabled && state.fishingOverlay.islandTheme !== 'system'
        ? state.fishingOverlay.islandTheme : state.theme,
      language: state.language,
      backendOS: state.backendOS,
      anyInstanceRunning: state.instances.some((inst) => inst.isRunning),
    })),
  );

  const metadata = useAppStore(useShallow(state => state.debugOverlay.enabled && state.debugOverlay.island ? {
    language: state.language, projectInterface: state.projectInterface, interfaceTranslations: state.interfaceTranslations,
    instances: state.instances, maaTaskIdMapping: state.maaTaskIdMapping, taskIdToName: state.taskIdToName,
  } : null));
  const labels = useMemo(() => {
    const state = metadata;
    const result: Record<string, string> = {};
    if (!state) return result;
    const translations = state.interfaceTranslations[getInterfaceLangKey(state.language)];
    for (const task of state.projectInterface?.task ?? []) {
      const label = resolveI18nText(task.label, translations) || task.name;
      result['name:' + task.name] = label;
      if (task.entry) result['entry:' + task.entry] = label;
    }
    for (const inst of state.instances) {
      result['instance:' + inst.id] = inst.name;
      for (const [id, selectedId] of Object.entries(state.maaTaskIdMapping[inst.id] ?? {})) {
        const task = inst.selectedTasks.find(item => item.id === selectedId);
        if (task) result['task:' + inst.id + ':' + id] = task.customName ||
          result['name:' + task.taskName] || state.taskIdToName[Number(id)] || task.taskName;
      }
    }
    for (const [id, label] of Object.entries(state.taskIdToName)) result['id:' + id] = label;
    return result;
  }, [metadata]);
  const explorationEnabled = useExplorationStore((state) => state.enabled);
  const agentSelected = useAppStore((state) => hasAgentExploration(state.explorationSettings));
  const taskRunning = anyInstanceRunning || (explorationEnabled && agentSelected);

  const hasActivatedRef = useRef(false);
  const isWindowsTauri = isTauri() && ready && backendOS === 'windows';

  // 同步最新配置与显示态到 Rust 调试悬浮窗控制器
  useEffect(() => {
    // 调试悬浮窗仅 Windows 支持；Linux/macOS 不创建窗口，也不发送同步请求。
    if (!isWindowsTauri) return;
    if (!debugOverlay.enabled && !hasActivatedRef.current) return;
    if (debugOverlay.enabled) {
      hasActivatedRef.current = true;
    }

    const visible =
      debugOverlay.enabled && (debugOverlay.showMode === 'always' || taskRunning);

    void invoke('sync_debug_overlay', {
      options: {
        enabled: debugOverlay.enabled,
        visible,
        island: !!debugOverlay.island,
        glassTheme,
        debugLabels: labels,
        islandMode: debugOverlay.islandMode,
        position: debugOverlay.position,
        customX: debugOverlay.customX ?? null,
        customY: debugOverlay.customY ?? null,
        collapsed: debugOverlay.collapsed,
        antiCapture: debugOverlay.antiCapture,
        clickThroughLocked: debugOverlay.clickThroughLocked,
        opacity: debugOverlay.opacity / 100,
        headerHeight: 36,
        showDetailLogs: debugOverlay.showDetailLogs,
        maxLogLines: debugOverlay.maxLogLines,
        taskRunning,
        language,
      },
    }).catch((err) => {
      loggers.app.warn('同步调试悬浮窗失败:', err);
    });
  }, [isWindowsTauri, debugOverlay, taskRunning, language, glassTheme, labels]);

  return isWindowsTauri && debugOverlay.enabled ? <DebugOverlayActiveBridge key={debugOverlay.island ? 'island' : 'classic'} /> : null;
}
