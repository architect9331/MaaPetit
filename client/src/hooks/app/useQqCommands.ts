import { useEffect } from 'react';
import { useAppStore } from '@/stores/appStore';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { taskStartService } from '@/services/taskStartService';
import { sendQqStats, type QqStatsKind } from '@/services/qqStatsReport';
import { loggers } from '@/utils/logger';
import { isTauri } from '@/utils/windowUtils';

const log = loggers.app;

export function useQqCommands() {
  // QQ 统计指令：用内置的钓鱼小结格式生成并回发
  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listen<{ kind?: QqStatsKind; requestId?: string }>('qq-stats-request', (event) => {
      const kind = event.payload?.kind;
      const requestId = event.payload?.requestId;
      if (!kind || !requestId) return;
      void sendQqStats(kind, requestId).catch((err) => log.error('统计指令处理失败', err));
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  // QQ 指令：切换到指定自动流，并走和点击「开始任务」一样的启动流程
  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listen<{ instanceId?: string; requestId?: string }>('qq-command-start', (event) => {
      const id = event.payload?.instanceId;
      const requestId = event.payload?.requestId;
      if (!id || !requestId) return;
      void (async () => {
        const state = useAppStore.getState();
        const target = state.instances.find((inst) => inst.id === id);
        if (!target) {
          await invoke('qq_start_result', {
            requestId,
            status: 'failed',
            reason: 'missing',
          }).catch(() => {});
          return;
        }
        // 执行前复核请求仍有效：未过期、开关打开、绑定未换、实例仍存在。
        const allowed = await invoke<boolean>('qq_start_check', { requestId }).catch(() => false);
        if (!allowed) {
          log.warn('QQ 启动请求已过期或失效，已取消执行');
          return;
        }
        state.setActiveInstance(id);
        state.setCurrentPage('main');
        const stillAllowed = await invoke<boolean>('qq_start_check', { requestId }).catch(() => false);
        if (!stillAllowed) {
          log.warn('QQ 启动请求在切换界面前后失效，已取消执行');
          return;
        }
        try {
          const outcome = await taskStartService.startWithPreflight(target, { requestId });
          log.info(`QQ 指令启动 ${target.name}: ${outcome.status}`);
          try {
            await invoke('qq_start_result', {
              requestId,
              status: outcome.status,
              reason: outcome.status === 'failed' ? outcome.reason : undefined,
            });
          } catch (receiptError) {
            log.warn(`QQ 指令启动回执发送失败 ${target.name}`, receiptError);
          }
        } catch (err) {
          log.error(`QQ 指令启动 ${target.name} 失败`, err);
          try {
            await invoke('qq_start_result', {
              requestId,
              status: 'failed',
              reason: 'start',
            });
          } catch (receiptError) {
            log.warn(`QQ 指令失败回执发送失败 ${target.name}`, receiptError);
          }
        }
      })();
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);
}
