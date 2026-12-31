import { useSettingMatch } from '@/features/settings/settingFilter';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { RefreshCw } from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import { useAppStore } from '@/stores/appStore';
import { useShallow } from 'zustand/react/shallow';
import { isTauri } from '@/utils/paths';
import { SwitchButton } from '@/components/ui/FormControls';
import { HelpTip } from '@/components/ui/HelpTip';
import { SelectDropdown } from '@/components/ui/SelectDropdown';
import { command } from '@/utils/hostClient';
import { getCurrentLogFileName, loggers } from '@/utils/logger';
import {
  formatStorageBytes,
  type StorageUsageReport,
  type CacheCleanupResult,
  type CleanupStats,
} from '@/services/logRetention';
import { useExplorationStore } from '@/services/explorationService';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { useExportLogs } from '@/hooks/useExportLogs';
import { ExportLogsModal } from '@/components/shell/ExportLogsModal';
import { DirectoryButton } from './DirectoryButton';

const RETENTION_DAY_OPTIONS = [7, 14, 30, 90] as const;

export function LogsStorageSection() {
  const show = useSettingMatch();
  const { t } = useTranslation();
  const {
    instances,
    autoClearLogsOnLaunch,
    setAutoClearLogsOnLaunch,
    logRetentionDays,
    setLogRetentionDays,
    downloadStatus,
    installStatus,
    downloadSavePath,
  } = useAppStore(
    useShallow((state) => ({
      instances: state.instances,
      autoClearLogsOnLaunch: state.autoClearLogsOnLaunch,
      setAutoClearLogsOnLaunch: state.setAutoClearLogsOnLaunch,
      logRetentionDays: state.logRetentionDays,
      setLogRetentionDays: state.setLogRetentionDays,
      downloadStatus: state.downloadStatus,
      installStatus: state.installStatus,
      downloadSavePath: state.downloadSavePath,
    })),
  );

  const explorationActive = useExplorationStore(
    (state) =>
      state.enabled &&
      (state.status === 'starting' || state.status === 'running' || state.status === 'stopping'),
  );
  const [confirmClearLogs, setConfirmClearLogs] = useState(false);
  const [clearingLogs, setClearingLogs] = useState(false);
  const [confirmClearCache, setConfirmClearCache] = useState(false);
  const [clearingCache, setClearingCache] = useState(false);
  const [confirmClearRuntime, setConfirmClearRuntime] = useState(false);
  const [clearingRuntime, setClearingRuntime] = useState(false);
  const [pendingRetentionDays, setPendingRetentionDays] = useState<number | null>(null);
  const [storageUsage, setStorageUsage] = useState<StorageUsageReport | null>(null);
  const [loadingStorage, setLoadingStorage] = useState(false);

  const logsInUse = instances.some((instance) => instance.isRunning) || explorationActive;
  const cacheInUse = downloadStatus === 'downloading' || installStatus === 'installing';
  const tauriRuntime = isTauri();

  const refreshStorageUsage = useCallback(async () => {
    setLoadingStorage(true);
    try {
      const report = await command<StorageUsageReport>('get_storage_usage', '/storage/usage', {
        pendingUpdatePath: downloadSavePath || null,
      });
      setStorageUsage(report);
    } catch (error) {
      loggers.ui.warn('查询本地存储占用失败:', error);
    } finally {
      setLoadingStorage(false);
    }
  }, [downloadSavePath]);

  const storageVisible = show(
    'settings.cards.logsManagement',
    'settings.cards.cacheCleanup',
    'debug.storageLogs',
    'debug.storageCache',
    'debug.exportLogs',
    'debug.clearLogFiles',
    'debug.clearCache',
    'debug.logRetention',
    'settings.autoClearLogsOnLaunch',
  );
  useEffect(() => {
    if (storageVisible) void refreshStorageUsage();
  }, [refreshStorageUsage, storageVisible]);

  const handleClearLogFiles = async () => {
    if (clearingLogs || logsInUse) return;
    setConfirmClearLogs(false);
    setClearingLogs(true);
    try {
      await command<number>('clear_log_files', '/storage/logs', {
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
      const result = await command<CacheCleanupResult>(
        'cleanup_cache_artifacts',
        '/storage/cleanup',
        {
          pendingUpdatePath: downloadSavePath || null,
          forceManual: true,
          confirmed: true,
        },
      );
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

  const { exportModal, handleExportLogs, closeExportModal, openExportedFile } = useExportLogs();

  const showLogsCard = show(
    'settings.cards.logsManagement',
    'debug.storageLogs',
    'debug.exportLogs',
    'debug.clearLogFiles',
    'debug.logRetention',
    'settings.autoClearLogsOnLaunch',
  );
  const showCacheCard = show(
    'settings.cards.cacheCleanup',
    'debug.storageCache',
    'debug.clearCache',
  );

  return (
    <section id="section-logs" className="space-y-4">
      <h2 className="text-base font-bold text-text-primary">{t('settings.nav.logs')}</h2>

      {/* 日志导出与清理 */}
      <div hidden={!showLogsCard} className="mp-card">
        <div className="mp-card-head">
          <h3 className="mp-card-title">{t('settings.cards.logsManagement')}</h3>
          <div className="flex flex-wrap gap-2">
            <DirectoryButton kind="logs" />
            <button
              type="button"
              onClick={() => void refreshStorageUsage()}
              disabled={loadingStorage}
              className="mp-btn mp-btn-sm"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingStorage ? 'animate-spin' : ''}`} />
              <span>{t('debug.storageUsageRefresh')}</span>
            </button>
          </div>
        </div>

        <div
          hidden={
            !show(
              'settings.cards.logsManagement',
              'debug.storageLogs',
              'debug.exportLogs',
              'debug.clearLogFiles',
            )
          }
          className="mp-set-row"
        >
          <div className="mp-set-row-left">
            <div className="flex flex-wrap items-center gap-2">
              <div className="mp-set-row-label">
                <span>{t('debug.storageLogs')}</span>
                <HelpTip
                  alwaysVisible
                  content={
                    storageUsage && (storageUsage.visionBytes > 0 || storageUsage.onErrorBytes > 0)
                      ? `${t('debug.storageLogsBreakdown', {
                          vision: formatStorageBytes(storageUsage.visionBytes),
                          onError: formatStorageBytes(storageUsage.onErrorBytes),
                        })}；${t('debug.exportLogsHint')}`
                      : t('debug.exportLogsHint')
                  }
                />
              </div>
              <span className="mp-pill mp-pill-neutral font-mono tabular-nums">
                {storageUsage ? formatStorageBytes(storageUsage.logsBytes) : '—'}
              </span>
            </div>
          </div>
          <div className="mp-set-row-right">
            <button
              type="button"
              onClick={() => void handleExportLogs()}
              disabled={exportModal.show && exportModal.status === 'exporting'}
              className="mp-btn mp-btn-sm mp-btn-primary disabled:opacity-45 disabled:cursor-not-allowed"
            >
              {t('debug.exportLogs')}
            </button>
            <button
              type="button"
              onClick={() => setConfirmClearLogs(true)}
              disabled={clearingLogs || logsInUse}
              data-mp-tooltip={logsInUse ? t('debug.clearLogFilesBusy') : t('debug.clearLogFiles')}
              className="mp-btn mp-btn-sm mp-btn-ghost text-error hover:text-error disabled:opacity-45"
            >
              {t('debug.clearLogFiles')}
            </button>
          </div>
        </div>

        <div
          hidden={!show('settings.cards.logsManagement', 'debug.logRetention')}
          className="mp-set-row"
        >
          <div className="mp-set-row-left">
            <div className="mp-set-row-label">
              <span>{t('debug.logRetention')}</span>
              <HelpTip alwaysVisible content={t('debug.logRetentionHint')} />
            </div>
          </div>
          <div className="mp-set-row-right">
            <SelectDropdown
              value={String(logRetentionDays)}
              ariaLabel={t('debug.logRetention')}
              className="min-w-[140px]"
              triggerClassName="mp-control-sm"
              minMenuWidth={160}
              onChange={(val) => {
                const days = Number(val);
                if (days === 0) setLogRetentionDays(0);
                else setPendingRetentionDays(days);
              }}
              options={[
                { value: '0', label: t('debug.keepAllLogs') },
                ...RETENTION_DAY_OPTIONS.map((days) => ({
                  value: String(days),
                  label: t('debug.keepLogDays', { days }),
                })),
              ]}
            />
          </div>
        </div>

        <div
          hidden={!show('settings.cards.logsManagement', 'settings.autoClearLogsOnLaunch')}
          className="mp-set-row"
        >
          <div className="mp-set-row-left">
            <div className="mp-set-row-label">
              <span>{t('settings.autoClearLogsOnLaunch')}</span>
              <HelpTip alwaysVisible content={t('settings.autoClearLogsOnLaunchHint')} />
            </div>
          </div>
          <div className="mp-set-row-right">
            <SwitchButton
              ariaLabel={t('settings.autoClearLogsOnLaunch')}
              value={autoClearLogsOnLaunch}
              onChange={(v) => setAutoClearLogsOnLaunch(v)}
            />
          </div>
        </div>
      </div>

      {/* 缓存与运行时空间清理 */}
      <div hidden={!showCacheCard} className="mp-card">
        <div className="mp-card-head">
          <h3 className="mp-card-title">{t('settings.cards.cacheCleanup')}</h3>
        </div>

        <div
          hidden={!show('settings.cards.cacheCleanup', 'debug.storageCache', 'debug.clearCache')}
          className="mp-set-row"
        >
          <div className="mp-set-row-left">
            <div className="flex flex-wrap items-center gap-2">
              <div className="mp-set-row-label">
                <span>{t('debug.storageCache')}</span>
                <HelpTip
                  alwaysVisible
                  content={
                    storageUsage?.webviewCleanupScheduled
                      ? t('debug.storageCacheScheduled')
                      : t('debug.cleanupHint')
                  }
                />
              </div>
              <span className="mp-pill mp-pill-neutral font-mono tabular-nums">
                {storageUsage ? formatStorageBytes(storageUsage.cacheBytes) : '—'}
              </span>
            </div>
          </div>
          <div className="mp-set-row-right">
            <button
              type="button"
              onClick={() => setConfirmClearCache(true)}
              disabled={clearingCache || cacheInUse}
              data-mp-tooltip={cacheInUse ? t('debug.clearCacheBusy') : t('debug.clearCache')}
              className="mp-btn mp-btn-sm disabled:opacity-45"
            >
              {t('debug.clearCache')}
            </button>
          </div>
        </div>

        {tauriRuntime && storageUsage && storageUsage.webviewRuntimeBytes > 0 && (
          <div hidden={!show('settings.cards.cacheCleanup')} className="mp-set-row">
            <div className="mp-set-row-left">
              <div className="flex flex-wrap items-center gap-2">
                <div className="mp-set-row-label">
                  <span>{t('debug.storageWebviewRuntime')}</span>
                  <HelpTip
                    alwaysVisible
                    content={
                      storageUsage.webviewRuntimeInUse
                        ? t('debug.storageWebviewRuntimeInUse')
                        : t('debug.storageWebviewRuntimeUnused')
                    }
                  />
                </div>
                <span className="mp-pill mp-pill-neutral font-mono tabular-nums">
                  {formatStorageBytes(storageUsage.webviewRuntimeBytes)} ·{' '}
                  {storageUsage.webviewRuntimeInUse
                    ? t('debug.storageWebviewRuntimeInUse')
                    : t('debug.storageWebviewRuntimeUnused')}
                </span>
              </div>
            </div>
            {!storageUsage.webviewRuntimeInUse && (
              <div className="mp-set-row-right">
                <button
                  type="button"
                  onClick={() => setConfirmClearRuntime(true)}
                  disabled={clearingRuntime}
                  className="mp-btn mp-btn-sm disabled:opacity-45"
                >
                  {t('debug.clearWebviewRuntime')}
                </button>
              </div>
            )}
          </div>
        )}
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
