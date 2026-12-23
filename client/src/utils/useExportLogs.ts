import { useState, useCallback } from 'react';
import { isTauri } from '@/utils/paths';
import {
  flushFileLogs,
  getFileLogContentAnchor,
  loggers,
  resumeFileLogs,
  suspendFileLogs,
} from '@/utils/logger';
import {
  collectRuntimeDiagnosticContext,
  toExportClientContext,
  toWebLogExport,
} from '@/utils/diagnosticContext';
import { useAppStore } from '@/stores/appStore';
import { useIntegrityStore } from '@/stores/integrityStore';

export type ExportStatus = 'idle' | 'exporting' | 'success' | 'error';

export interface ExportLogsState {
  show: boolean;
  status: ExportStatus;
  zipPath?: string;
  error?: string;
}

// 两个导出入口复用同一份桌面诊断包。是否打开所在目录由调用方决定。
export async function exportDiagnosticLogs() {
  const state = useAppStore.getState();
  const { projectInterface, activeInstanceId, instances, instanceCurrentTaskIndex } = state;
  const activeInstance = activeInstanceId
    ? instances.find((instance) => instance.id === activeInstanceId)
    : undefined;
  const activeIdx = activeInstanceId ? (instanceCurrentTaskIndex?.[activeInstanceId] ?? 0) : 0;
  const activeTask = activeInstance?.selectedTasks?.[activeIdx];
  // Rust 侧用 instanceId 查遥测 run.id 填 Run-ID；Task-ID 用任务名——前端拿不到
  // MaaFW 的数字 task id，任务名是日志与遥测里唯一能检索到的稳定标识。
  const instanceId = activeInstanceId ?? undefined;
  const taskId = activeTask?.taskName;
  // 先刷盘，再立刻冻结写入：后续任何 await 期间都不允许日志继续落盘。
  await flushFileLogs(1500);
  try {
    const drained = await suspendFileLogs();
    // 没能在超时内停稳就放弃锚点，避免把仍在增长的日志误标成被外部改动。
    const anchor = drained ? getFileLogContentAnchor() : null;
    const clientContext = toExportClientContext(await collectRuntimeDiagnosticContext(), {
      instanceId,
      taskId,
      contentAnchors: anchor ? [anchor] : undefined,
    });
    const { invoke } = await import('@tauri-apps/api/core');
    const zipPath = await invoke<string>('export_logs', {
      projectName: projectInterface?.name,
      projectVersion: projectInterface?.version,
      clientContext,
    });
    void useIntegrityStore.getState().refresh();
    return zipPath;
  } finally {
    resumeFileLogs();
  }
}

export function useExportLogs() {
  const [exportModal, setExportModal] = useState<ExportLogsState>({
    show: false,
    status: 'idle',
  });

  const handleExportLogs = useCallback(async () => {
    if (!isTauri()) {
      const { instanceLogs } = useAppStore.getState();
      const link = document.createElement('a');
      link.download = 'MaaPetit-logs.json';
      const data = JSON.stringify(toWebLogExport(instanceLogs), null, 2);
      link.href = URL.createObjectURL(new Blob([data], { type: 'application/json' }));
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      return;
    }

    setExportModal({ show: true, status: 'exporting' });
    try {
      const zipPath = await exportDiagnosticLogs();
      loggers.ui.info('日志已导出');

      setExportModal({ show: true, status: 'success', zipPath });

      // 打开所在目录并选中文件
      const { revealItemInDir } = await import('@tauri-apps/plugin-opener');
      await revealItemInDir(zipPath).catch(() => loggers.ui.warn('无法打开导出目录'));
    } catch (err) {
      loggers.ui.error('导出日志失败');
      setExportModal({
        show: true,
        status: 'error',
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }, []);

  const closeExportModal = useCallback(() => {
    setExportModal({ show: false, status: 'idle' });
  }, []);

  const openExportedFile = useCallback(async () => {
    if (!exportModal.zipPath) return;
    try {
      const { revealItemInDir } = await import('@tauri-apps/plugin-opener');
      await revealItemInDir(exportModal.zipPath);
    } catch {
      loggers.ui.error('打开导出文件失败');
    }
  }, [exportModal.zipPath]);

  return {
    exportModal,
    handleExportLogs,
    closeExportModal,
    openExportedFile,
  };
}
