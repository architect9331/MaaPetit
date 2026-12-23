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
  // 先刷盘，保证导出包包含本次会话最新的前端日志。
  await flushFileLogs(1500);
  const anchor = getFileLogContentAnchor();
  const clientContext = toExportClientContext(await collectRuntimeDiagnosticContext(), {
    instanceId,
    taskId,
    contentAnchors: anchor ? [anchor] : undefined,
  });
  // 冻结前端日志写入：导出期间不再追加，锚点的"长度必须相等"判定才成立。
  suspendFileLogs();
  try {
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
