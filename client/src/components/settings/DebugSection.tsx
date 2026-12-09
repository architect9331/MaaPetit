import { useState, useEffect, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Bug,
  RefreshCw,
  FolderOpen,
  ScrollText,
  Network,
  Archive,
  Eraser,
  HardDrive,
  Trash2,
} from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';

import { useAppStore } from '@/stores/appStore';
import { useShallow } from 'zustand/react/shallow';
import { maaService } from '@/services/maaService';
import { getCurrentLogFileName, loggers } from '@/utils/logger';
import {
  formatStorageBytes,
  type StorageUsageReport,
  type CacheCleanupResult,
  type CleanupStats,
} from '@/utils/logRetention';
import { useExplorationStore } from '@/services/explorationService';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { isTauri, getDebugDir, getConfigDir, openDirectory } from '@/utils/paths';
import { useExportLogs } from '@/utils/useExportLogs';
import { SwitchButton } from '@/components/FormControls';
import { ExportLogsModal } from './ExportLogsModal';

const RETENTION_DAY_OPTIONS = [7, 14, 30, 90] as const;

export function DebugSection() {
  const { t } = useTranslation();
  const {
    projectInterface,
    dataPath,
    devMode,
    setDevMode,
    saveDraw,
    setSaveDraw,
    tcpCompatMode,
    setTcpCompatMode,
    backendOS,
    backendArch,
    instances,
    logRetentionDays,
    setLogRetentionDays,
    downloadStatus,
    installStatus,
    downloadSavePath,
  } = useAppStore(
    useShallow((state) => ({
      projectInterface: state.projectInterface,
      dataPath: state.dataPath,
      devMode: state.devMode,
      setDevMode: state.setDevMode,
      saveDraw: state.saveDraw,
      setSaveDraw: state.setSaveDraw,
      tcpCompatMode: state.tcpCompatMode,
      setTcpCompatMode: state.setTcpCompatMode,
      backendOS: state.backendOS,
      backendArch: state.backendArch,
      instances: state.instances,
      logRetentionDays: state.logRetentionDays,
      setLogRetentionDays: state.setLogRetentionDays,
      downloadStatus: state.downloadStatus,
      installStatus: state.installStatus,
      downloadSavePath: state.downloadSavePath,
    })),
  );
  const explorationEnabled = useExplorationStore((state) => state.enabled);
  const [confirmClearLogs, setConfirmClearLogs] = useState(false);
  const [clearingLogs, setClearingLogs] = useState(false);
  const [confirmClearCache, setConfirmClearCache] = useState(false);
  const [clearingCache, setClearingCache] = useState(false);
  const [confirmClearRuntime, setConfirmClearRuntime] = useState(false);
  const [clearingRuntime, setClearingRuntime] = useState(false);
  const [pendingRetentionDays, setPendingRetentionDays] = useState<number | null>(null);
  const [storageUsage, setStorageUsage] = useState<StorageUsageReport | null>(null);
  const [loadingStorage, setLoadingStorage] = useState(false);

  const logsInUse = instances.some((instance) => instance.isRunning) || explorationEnabled;
  const cacheInUse = downloadStatus === 'downloading' || installStatus === 'installing';

  const refreshStorageUsage = useCallback(async () => {
    if (!isTauri()) return;
    setLoadingStorage(true);
    try {
      const report = await invoke<StorageUsageReport>('get_storage_usage', {
        pendingUpdatePath: downloadSavePath || null,
      });
      setStorageUsage(report);
    } catch (error) {
      loggers.ui.warn('查询本地存储占用失败:', error);
    } finally {
      setLoadingStorage(false);
    }
  }, [downloadSavePath]);

  useEffect(() => {
    void refreshStorageUsage();
  }, [refreshStorageUsage]);

  const handleClearLogFiles = async () => {
    if (clearingLogs || logsInUse) return;
    setConfirmClearLogs(false);
    setClearingLogs(true);
    try {
      await invoke<number>('clear_log_files', {
        excludeFileName: getCurrentLogFileName(),
        confirmed: true,
      });
      toast.success(t('debug.clearLogFilesDone'));
      void refreshStorageUsage();
    } catch (error) {
      loggers.ui.error('清理日志文件失败:', error);
      toast.error(t('debug.clearLogFilesFailed'));
    } finally {
      setClearingLogs(false);
    }
  };

  const handleClearCache = async () => {
    if (clearingCache || cacheInUse) return;
    setConfirmClearCache(false);
    setClearingCache(true);
    try {
      const result = await invoke<CacheCleanupResult>('cleanup_cache_artifacts', {
        pendingUpdatePath: downloadSavePath || null,
        forceManual: true,
      });
      const freedText = formatStorageBytes(result.freedBytes);
      if (result.freedBytes > 0 && result.webviewCleanupScheduled) {
        toast.success(t('debug.clearCacheDoneScheduled', { size: freedText }));
      } else if (result.freedBytes > 0) {
        toast.success(t('debug.clearCacheDone', { size: freedText }));
      } else if (result.webviewCleanupScheduled) {
        toast.success(t('debug.clearCacheDoneScheduledOnly'));
      } else {
        toast.info(t('debug.clearCacheNothing'));
      }
      void refreshStorageUsage();
    } catch (error) {
      loggers.ui.error('清理本地缓存失败:', error);
      toast.error(t('debug.clearCacheFailed'));
    } finally {
      setClearingCache(false);
    }
  };

  const handleClearUnusedRuntime = async () => {
    if (clearingRuntime) return;
    setConfirmClearRuntime(false);
    setClearingRuntime(true);
    try {
      const stats = await invoke<CleanupStats>('clear_unused_webview2_runtime', {
        confirmed: true,
      });
      toast.success(
        t('debug.clearWebviewRuntimeDone', { size: formatStorageBytes(stats.freedBytes) }),
      );
      void refreshStorageUsage();
    } catch (error) {
      loggers.ui.error('删除未使用的 WebView2 运行时失败:', error);
      toast.error(t('debug.clearWebviewRuntimeFailed'));
    } finally {
      setClearingRuntime(false);
    }
  };

  const [mxuVersion, setMxuVersion] = useState<string | null>(null);
  const [maafwVersion, setMaafwVersion] = useState<string | null>(null);
  const [exeDir, setExeDir] = useState<string | null>(null);
  const [cwd, setCwd] = useState<string | null>(null);
  const [webview2Dir, setWebview2Dir] = useState<{ path: string; system: boolean } | null>(null);
  const [systemInfo, setSystemInfo] = useState<{
    os: string;
    osVersion: string;
    arch: string;
    tauriVersion: string;
  } | null>(null);

  const { exportModal, handleExportLogs, closeExportModal, openExportedFile } = useExportLogs();

  const version = projectInterface?.version || '0.1.0';

  // 版本信息（用于调试展示）
  useEffect(() => {
    const loadVersions = async () => {
      // mxu 版本
      if (isTauri()) {
        try {
          const { getVersion } = await import('@tauri-apps/api/app');
          setMxuVersion(await getVersion());
        } catch {
          setMxuVersion(__MXU_VERSION__ || null);
        }
      } else {
        setMxuVersion(__MXU_VERSION__ || null);
      }

      // maafw 版本（Tauri 直接调用，浏览器走 HTTP API）
      try {
        setMaafwVersion(await maaService.getVersion());
      } catch {
        setMaafwVersion(null);
      }

      // 路径信息和系统信息（仅在 Tauri 环境有意义）
      if (isTauri()) {
        try {
          const { invoke } = await import('@tauri-apps/api/core');
          const [exeDirResult, cwdResult, sysInfo, webview2DirResult] = await Promise.all([
            invoke<string>('get_exe_dir'),
            invoke<string>('get_cwd'),
            invoke<{ os: string; os_version: string; arch: string; tauri_version: string }>(
              'get_system_info',
            ),
            invoke<{ path: string; system: boolean }>('get_webview2_dir'),
          ]);
          setExeDir(exeDirResult);
          setCwd(cwdResult);
          setWebview2Dir(webview2DirResult);
          setSystemInfo({
            os: sysInfo.os,
            osVersion: sysInfo.os_version,
            arch: sysInfo.arch,
            tauriVersion: sysInfo.tauri_version,
          });
        } catch {
          setExeDir(null);
          setCwd(null);
          setSystemInfo(null);
        }
      } else {
        // 浏览器环境：从 store 读取后端真实 OS/架构
        if (backendOS) {
          setSystemInfo({
            os: backendOS,
            osVersion: '',
            arch: backendArch || '',
            tauriVersion: '',
          });
        }
      }
    };

    loadVersions();
  }, []);

  // 调试：打开配置目录
  const handleOpenConfigDir = async () => {
    if (!isTauri() || !dataPath) {
      loggers.ui.warn('仅 Tauri 环境支持打开目录, dataPath:', dataPath);
      return;
    }

    try {
      const configPath = await getConfigDir();
      loggers.ui.info('打开配置目录:', configPath);
      await openDirectory(configPath);
    } catch (err) {
      loggers.ui.error('打开配置目录失败:', err);
    }
  };

  // 调试：打开日志目录
  const handleOpenLogDir = async () => {
    if (!isTauri() || !dataPath) {
      loggers.ui.warn('仅 Tauri 环境支持打开目录, dataPath:', dataPath);
      return;
    }

    try {
      const logPath = await getDebugDir();
      loggers.ui.info('打开日志目录:', logPath);
      await openDirectory(logPath);
    } catch (err) {
      loggers.ui.error('打开日志目录失败:', err);
    }
  };

  return (
    <section id="section-debug" className="space-y-4 scroll-mt-4">
      <h2 className="text-sm font-semibold text-text-primary uppercase tracking-wider flex items-center gap-2">
        <Bug className="w-4 h-4" />
        {t('debug.title')}
      </h2>

      <div className="bg-bg-secondary rounded-xl p-4 border border-border space-y-4">
        {/* 版本信息 */}
        <div className="text-sm text-text-secondary space-y-1">
          <p className="font-medium text-text-primary">{t('debug.versions')}</p>
          <p>
            {t('debug.interfaceVersion', { name: projectInterface?.name || 'interface' })}:{' '}
            <span className="font-mono text-text-primary">{version || '-'}</span>
          </p>
          <p>
            {t('debug.maafwVersion')}:{' '}
            <span className="font-mono text-text-primary">
              {maafwVersion || t('maa.notInitialized')}
            </span>
          </p>
          <p>
            {t('debug.mxuVersion')}:{' '}
            <span className="font-mono text-text-primary">{mxuVersion || '-'}</span>
          </p>
        </div>

        {/* 环境信息 */}
        <div className="text-sm text-text-secondary space-y-1">
          <p>
            {t('debug.environment')}:{' '}
            <span className="font-mono text-text-primary">
              {isTauri() ? t('debug.envTauri') : t('debug.envBrowser')}
            </span>
          </p>
        </div>

        {/* 系统信息 */}
        {systemInfo && (
          <div className="text-sm text-text-secondary space-y-1">
            <p className="font-medium text-text-primary">{t('debug.systemInfo')}</p>
            <p>
              {t('debug.operatingSystem')}:{' '}
              <span className="font-mono text-text-primary">{systemInfo.osVersion}</span>
            </p>
            <p>
              {t('debug.architecture')}:{' '}
              <span className="font-mono text-text-primary">{systemInfo.arch}</span>
            </p>
            <p>
              {t('debug.tauriVersion')}:{' '}
              <span className="font-mono text-text-primary">{systemInfo.tauriVersion}</span>
            </p>
          </div>
        )}

        {/* 路径信息（仅 Tauri 环境显示） */}
        {isTauri() && (exeDir || cwd) && (
          <div className="text-sm text-text-secondary space-y-1">
            <p className="font-medium text-text-primary">{t('debug.pathInfo')}</p>
            {cwd && (
              <p className="break-all">
                {t('debug.cwd')}: <span className="font-mono text-text-primary text-xs">{cwd}</span>
              </p>
            )}
            {exeDir && (
              <p className="break-all">
                {t('debug.exeDir')}:{' '}
                <span className="font-mono text-text-primary text-xs">{exeDir}</span>
              </p>
            )}
            <p className="break-all">
              {t('debug.webview2Dir')}:{' '}
              <span className="font-mono text-text-primary text-xs">
                {webview2Dir
                  ? webview2Dir.system
                    ? `(${t('debug.webview2System')})`
                    : webview2Dir.path
                  : '-'}
              </span>
            </p>
          </div>
        )}

        {/* 本地存储与缓存占用（仅 Tauri 环境显示） */}
        {isTauri() && (
          <div className="pt-4 border-t border-border space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm font-medium text-text-primary flex items-center gap-2">
                <HardDrive className="w-4 h-4 text-accent" />
                {t('debug.storageUsageTitle')}
              </p>
              <button
                onClick={() => void refreshStorageUsage()}
                disabled={loadingStorage}
                className="flex items-center gap-1.5 px-2.5 py-1 text-xs bg-bg-tertiary hover:bg-bg-hover text-text-secondary rounded-md transition-colors disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingStorage ? 'animate-spin' : ''}`} />
                {t('debug.storageUsageRefresh')}
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
              <div className="bg-bg-tertiary/60 rounded-lg px-3 py-2 space-y-0.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-text-secondary">{t('debug.storageLogs')}</span>
                  <span className="font-mono font-medium text-text-primary">
                    {storageUsage ? formatStorageBytes(storageUsage.logsBytes) : '-'}
                  </span>
                </div>
                {storageUsage && (storageUsage.visionBytes > 0 || storageUsage.onErrorBytes > 0) && (
                  <p className="text-[11px] text-text-muted">
                    {t('debug.storageLogsBreakdown', {
                      vision: formatStorageBytes(storageUsage.visionBytes),
                      onError: formatStorageBytes(storageUsage.onErrorBytes),
                    })}
                  </p>
                )}
              </div>

              <div className="bg-bg-tertiary/60 rounded-lg px-3 py-2 space-y-0.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-text-secondary">{t('debug.storageCache')}</span>
                  <span className="font-mono font-medium text-text-primary">
                    {storageUsage ? formatStorageBytes(storageUsage.cacheBytes) : '-'}
                  </span>
                </div>
                {storageUsage?.webviewCleanupScheduled && (
                  <p className="text-[11px] text-accent">{t('debug.storageCacheScheduled')}</p>
                )}
              </div>

              {storageUsage && storageUsage.webviewRuntimeBytes > 0 && (
                <div className="sm:col-span-2 bg-bg-tertiary/60 rounded-lg px-3 py-2 flex items-center justify-between gap-2">
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span className="text-text-secondary">
                        {t('debug.storageWebviewRuntime')}
                      </span>
                      <span className="font-mono font-medium text-text-primary">
                        {formatStorageBytes(storageUsage.webviewRuntimeBytes)}
                      </span>
                    </div>
                    <p className="text-[11px] text-text-muted">
                      {storageUsage.webviewRuntimeInUse
                        ? t('debug.storageWebviewRuntimeInUse')
                        : t('debug.storageWebviewRuntimeUnused')}
                    </p>
                  </div>
                  {!storageUsage.webviewRuntimeInUse && (
                    <button
                      onClick={() => setConfirmClearRuntime(true)}
                      disabled={clearingRuntime}
                      className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs bg-bg-secondary hover:bg-bg-hover border border-border rounded-md transition-colors disabled:opacity-50 shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      {t('debug.clearWebviewRuntime')}
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* 操作按钮 */}
        <div className="flex flex-wrap gap-2">
          <button
            onClick={handleOpenConfigDir}
            className="flex items-center gap-2 px-3 py-2 text-sm bg-bg-tertiary hover:bg-bg-hover rounded-lg transition-colors"
          >
            <FolderOpen className="w-4 h-4" />
            {t('debug.openConfigDir')}
          </button>
          <button
            onClick={handleOpenLogDir}
            className="flex items-center gap-2 px-3 py-2 text-sm bg-bg-tertiary hover:bg-bg-hover rounded-lg transition-colors"
          >
            <ScrollText className="w-4 h-4" />
            {t('debug.openLogDir')}
          </button>
          <button
            onClick={handleExportLogs}
            disabled={exportModal.show && exportModal.status === 'exporting'}
            className="flex items-center gap-2 px-3 py-2 text-sm bg-bg-tertiary hover:bg-bg-hover rounded-lg transition-colors disabled:opacity-50"
            title={t('debug.exportLogsHint')}
          >
            <Archive className="w-4 h-4" />
            {t('debug.exportLogs')}
          </button>
          {isTauri() && (
            <>
              <button
                onClick={() => setConfirmClearLogs(true)}
                disabled={clearingLogs || logsInUse}
                title={logsInUse ? t('debug.clearLogFilesBusy') : t('debug.clearLogFiles')}
                className="flex items-center gap-2 px-3 py-2 text-sm bg-bg-tertiary hover:bg-bg-hover rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <Eraser className="w-4 h-4" />
                {t('debug.clearLogFiles')}
              </button>
              <button
                onClick={() => setConfirmClearCache(true)}
                disabled={clearingCache || cacheInUse}
                title={cacheInUse ? t('debug.clearCacheBusy') : t('debug.clearCache')}
                className="flex items-center gap-2 px-3 py-2 text-sm bg-bg-tertiary hover:bg-bg-hover rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <Trash2 className="w-4 h-4" />
                {t('debug.clearCache')}
              </button>
            </>
          )}
        </div>

        {isTauri() && (
          <div className="flex items-center justify-between gap-3 pt-4 border-t border-border">
            <div>
              <span className="font-medium text-text-primary">{t('debug.logRetention')}</span>
              <p className="text-xs text-text-muted mt-0.5">{t('debug.logRetentionHint')}</p>
            </div>
            <select
              value={logRetentionDays}
              onChange={(event) => {
                const days = Number(event.target.value);
                if (days === 0) setLogRetentionDays(0);
                else setPendingRetentionDays(days);
              }}
              className="px-3 py-2 text-sm bg-bg-tertiary rounded-lg border border-border"
            >
              <option value={0}>{t('debug.keepAllLogs')}</option>
              {RETENTION_DAY_OPTIONS.map((days) => (
                <option key={days} value={days}>
                  {t('debug.keepLogDays', { days })}
                </option>
              ))}
            </select>
          </div>
        )}

        {/* 开发模式 */}
        <div className="flex items-center justify-between pt-4 border-t border-border">
          <div className="flex items-center gap-3">
            <RefreshCw className="w-5 h-5 text-accent" />
            <div>
              <span className="font-medium text-text-primary">{t('debug.devMode')}</span>
              <p className="text-xs text-text-muted mt-0.5">{t('debug.devModeHint')}</p>
            </div>
          </div>
          <SwitchButton value={devMode} onChange={(v) => setDevMode(v)} />
        </div>

        {/* 保存调试图像 */}
        <div className="flex items-center justify-between pt-4 border-t border-border">
          <div className="flex items-center gap-3">
            <Bug className="w-5 h-5 text-accent" />
            <div>
              <span className="font-medium text-text-primary">{t('debug.saveDraw')}</span>
              <p className="text-xs text-text-muted mt-0.5">{t('debug.saveDrawHint')}</p>
            </div>
          </div>
          <SwitchButton value={saveDraw} onChange={(v) => setSaveDraw(v)} />
        </div>

        {/* 通信兼容模式 */}
        <div className="flex items-center justify-between pt-4 border-t border-border">
          <div className="flex items-center gap-3">
            <Network className="w-5 h-5 text-accent" />
            <div>
              <span className="font-medium text-text-primary">{t('debug.tcpCompatMode')}</span>
              <p className="text-xs text-text-muted mt-0.5">{t('debug.tcpCompatModeHint')}</p>
            </div>
          </div>
          <SwitchButton value={tcpCompatMode} onChange={(v) => setTcpCompatMode(v)} />
        </div>
      </div>

      <ConfirmDialog
        open={pendingRetentionDays !== null}
        title={t('debug.logRetention')}
        message={t('debug.logRetentionConfirm', { days: pendingRetentionDays })}
        confirmText={t('common.confirm')}
        cancelText={t('common.cancel')}
        destructive
        onConfirm={() => {
          if (pendingRetentionDays !== null) setLogRetentionDays(pendingRetentionDays);
          setPendingRetentionDays(null);
        }}
        onCancel={() => setPendingRetentionDays(null)}
      />
      <ConfirmDialog
        open={confirmClearLogs}
        title={t('debug.clearLogFiles')}
        message={t('debug.clearLogFilesConfirm')}
        confirmText={t('common.confirm')}
        cancelText={t('common.cancel')}
        destructive
        confirmDisabled={clearingLogs || logsInUse}
        onConfirm={handleClearLogFiles}
        onCancel={() => setConfirmClearLogs(false)}
      />
      <ConfirmDialog
        open={confirmClearCache}
        title={t('debug.clearCache')}
        message={t('debug.clearCacheConfirm')}
        confirmText={t('common.confirm')}
        cancelText={t('common.cancel')}
        destructive
        confirmDisabled={clearingCache || cacheInUse}
        onConfirm={handleClearCache}
        onCancel={() => setConfirmClearCache(false)}
      />
      <ConfirmDialog
        open={confirmClearRuntime}
        title={t('debug.clearWebviewRuntime')}
        message={t('debug.clearWebviewRuntimeConfirm')}
        confirmText={t('common.confirm')}
        cancelText={t('common.cancel')}
        destructive
        confirmDisabled={clearingRuntime}
        onConfirm={handleClearUnusedRuntime}
        onCancel={() => setConfirmClearRuntime(false)}
      />
      {/* 导出日志 Modal */}
      <ExportLogsModal
        show={exportModal.show}
        status={exportModal.status === 'idle' ? 'exporting' : exportModal.status}
        zipPath={exportModal.zipPath}
        error={exportModal.error}
        onClose={closeExportModal}
        onOpen={openExportedFile}
      />
    </section>
  );
}
