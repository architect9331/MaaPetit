import { useState, useCallback, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Download,
  RefreshCw,
  CheckCircle,
  AlertCircle,
  Loader2,
  PartyPopper,
} from 'lucide-react';
import { DialogFrame } from '@/components/ui/DialogFrame';
import { useAppStore } from '@/stores/appStore';
import {
  installUpdate,
  restartApp,
  saveUpdateCompleteInfo,
  clearPendingUpdateInfo,
  FallbackUpdateError,
  isExecutableInstaller,
} from '@/services/updateService';
import { ReleaseNotes, DownloadProgressBar, useOpenUpdateSettings } from './UpdateInfoCard';
import { loggers } from '@/utils/logger';

export function InstallConfirmModal() {
  const { t } = useTranslation();
  const [installStage, setInstallStage] = useState<string>('');

  const {
    updateInfo,
    projectInterface,
    basePath,
    downloadSavePath,
    showInstallConfirmModal,
    installStatus,
    installError,
    downloadStatus,
    downloadProgress,
    downloadError,
    justUpdatedInfo,
    setShowInstallConfirmModal,
    setInstallStatus,
    setInstallError,
    setJustUpdatedInfo,
    resetInstallState,
    autoInstallPending,
    setAutoInstallPending,
  } = useAppStore();

  const currentVersion = projectInterface?.version || '';
  const projectName = projectInterface?.name;

  // 判断是否为"刚更新完成"模式
  const isJustUpdatedMode = !!justUpdatedInfo;

  // 开始安装
  const handleInstall = useCallback(async () => {
    if (!downloadSavePath || !basePath || !updateInfo) return;

    setInstallStatus('installing');
    setInstallError(null);
    setInstallStage('');

    try {
      const success = await installUpdate({
        zipPath: downloadSavePath,
        targetDir: basePath,
        newVersion: updateInfo.versionName,
        fullPackage: updateInfo.fullPackage,
        updateType: updateInfo.updateType,
        projectName,
        onProgress: (stage, detail) => {
          const stageText = t(`mirrorChyan.installStages.${stage}`, stage);
          if (detail) {
            const detailText = t(`mirrorChyan.installStages.${detail}`, detail);
            setInstallStage(`${stageText} (${detailText})`);
          } else {
            setInstallStage(stageText);
          }
        },
      });

      if (success) {
        setInstallStatus('completed');
      } else {
        setInstallStatus('failed');
        setInstallError(t('mirrorChyan.installFailed'));
      }
    } catch (error) {
      loggers.ui.error('安装失败:', error);
      setInstallStatus('failed');
      // 兜底更新成功时显示特殊提示
      if (error instanceof FallbackUpdateError) {
        setInstallError(error.message);
      } else {
        setInstallError(error instanceof Error ? error.message : String(error));
      }
    }
  }, [downloadSavePath, basePath, updateInfo, projectName, setInstallStatus, setInstallError, t]);

  // 重启应用（直接重启，不再确认）
  const handleRestart = useCallback(async () => {
    try {
      // 清除待安装更新信息（安装已完成）
      clearPendingUpdateInfo();
      // 保存更新完成信息，供重启后显示
      if (updateInfo) {
        saveUpdateCompleteInfo({
          previousVersion: currentVersion,
          newVersion: updateInfo.versionName,
          releaseNote: updateInfo.releaseNote,
          channel: updateInfo.channel,
          timestamp: Date.now(),
        });
      }
      await restartApp();
    } catch (error) {
      loggers.ui.error('重启失败:', error);
    }
  }, [updateInfo, currentVersion]);

  // 关闭模态框
  const handleClose = useCallback(() => {
    if (installStatus === 'installing') return;
    setShowInstallConfirmModal(false);
    if (installStatus === 'failed') {
      resetInstallState();
    }
    // 清除"刚更新完成"状态
    if (justUpdatedInfo) {
      setJustUpdatedInfo(null);
    }
  }, [
    installStatus,
    setShowInstallConfirmModal,
    resetInstallState,
    justUpdatedInfo,
    setJustUpdatedInfo,
  ]);

  // 跳转到设置页的更新分区去配置 CDK
  const openUpdateSettings = useOpenUpdateSettings();
  const handleOpenUpdateSettings = useCallback(() => {
    openUpdateSettings();
    setShowInstallConfirmModal(false); // 否则弹窗会盖住设置页
  }, [openUpdateSettings, setShowInstallConfirmModal]);

  // 用于追踪是否已触发自动安装，避免重复执行
  const autoInstallTriggered = useRef(false);
  // 用于追踪是否已触发自动重启，避免重复执行
  const autoRestartTriggered = useRef(false);

  // 当模态框打开且 installStatus 为 'installing' 时自动开始安装
  useEffect(() => {
    if (
      showInstallConfirmModal &&
      installStatus === 'installing' &&
      !autoInstallTriggered.current
    ) {
      autoInstallTriggered.current = true;
      // 实际执行安装逻辑
      (async () => {
        if (!downloadSavePath || !basePath || !updateInfo) {
          setInstallStatus('failed');
          setInstallError(t('taskRuntime.invalidDownloadPath'));
          return;
        }

        setInstallError(null);
        setInstallStage('');

        try {
          const success = await installUpdate({
            zipPath: downloadSavePath,
            targetDir: basePath,
            newVersion: updateInfo.versionName,
            fullPackage: updateInfo.fullPackage,
            updateType: updateInfo.updateType,
            projectName,
            onProgress: (stage, detail) => {
              const stageText = t(`mirrorChyan.installStages.${stage}`, stage);
              if (detail) {
                const detailText = t(`mirrorChyan.installStages.${detail}`, detail);
                setInstallStage(`${stageText} (${detailText})`);
              } else {
                setInstallStage(stageText);
              }
            },
          });

          if (success) {
            setInstallStatus('completed');
          } else {
            setInstallStatus('failed');
            setInstallError(t('mirrorChyan.installFailed'));
          }
        } catch (error) {
          loggers.ui.error('安装失败:', error);
          setInstallStatus('failed');
          // 兜底更新成功时显示特殊提示
          if (error instanceof FallbackUpdateError) {
            setInstallError(error.message);
          } else {
            setInstallError(error instanceof Error ? error.message : String(error));
          }
        }
      })();
    }

    // 重置标志当模态框关闭时
    if (!showInstallConfirmModal) {
      autoInstallTriggered.current = false;
      autoRestartTriggered.current = false;
    }
  }, [
    showInstallConfirmModal,
    installStatus,
    downloadSavePath,
    basePath,
    updateInfo,
    projectName,
    setInstallStatus,
    setInstallError,
    t,
  ]);

  // 自动安装：由 tryAutoInstallUpdate 触发，通过 autoInstallPending 标记
  useEffect(() => {
    if (showInstallConfirmModal && autoInstallPending && installStatus === 'idle') {
      setAutoInstallPending(false);
      // 标记已触发，防止 handleInstall 设置 installStatus='installing' 后
      // 上方的 installStatus==='installing' effect 再次调用 installUpdate（竞态双发）
      autoInstallTriggered.current = true;
      handleInstall();
    }
  }, [
    showInstallConfirmModal,
    autoInstallPending,
    installStatus,
    setAutoInstallPending,
    handleInstall,
  ]);

  // 判断当前是否为可执行安装程序（exe/dmg）
  const isExeInstaller = downloadSavePath && isExecutableInstaller(downloadSavePath);

  // 安装完成后自动重启（对于可执行安装程序什么都不做，让安装程序自己处理）
  useEffect(() => {
    if (installStatus === 'completed' && !autoRestartTriggered.current && !isJustUpdatedMode) {
      autoRestartTriggered.current = true;
      // 如果是可执行安装程序（exe/dmg），保存更新完成信息（带版本验证标记），让下次启动时检测
      // 用户需要手动运行安装程序，安装完成后重新启动应用会自动检测版本变化
      if (isExeInstaller && updateInfo) {
        // 保存更新完成信息（requireVersionCheck=true 表示需要验证版本）
        saveUpdateCompleteInfo({
          previousVersion: currentVersion,
          newVersion: updateInfo.versionName,
          releaseNote: updateInfo.releaseNote,
          channel: updateInfo.channel,
          timestamp: Date.now(),
          requireVersionCheck: true,
        });
        clearPendingUpdateInfo();
        // 不关闭弹窗、不重启
        return;
      }
      handleRestart();
    }
  }, [installStatus, isJustUpdatedMode, handleRestart, isExeInstaller, updateInfo, currentVersion]);

  // 如果没有打开模态框，或者既没有更新信息也没有刚更新完成信息，则不渲染
  if (!showInstallConfirmModal || (!updateInfo && !justUpdatedInfo)) return null;

  // 获取显示用的版本信息（优先使用刚更新完成信息）
  const displayVersionName = justUpdatedInfo?.newVersion || updateInfo?.versionName || '';
  const displayReleaseNote = justUpdatedInfo?.releaseNote || updateInfo?.releaseNote || '';
  const displayChannel = justUpdatedInfo?.channel || updateInfo?.channel;

  // 判断当前状态
  const isDownloading = downloadStatus === 'downloading';
  const isDownloadComplete = downloadStatus === 'completed';
  const isInstalling = installStatus === 'installing';
  const isInstallComplete = installStatus === 'completed';
  const isInstallFailed = installStatus === 'failed';

  // 判断是否需要显示更新日志
  const showReleaseNotes =
    isJustUpdatedMode || (!isInstallComplete && !isInstallFailed && !isInstalling);

  const modalTitle = isJustUpdatedMode ? (
    <span className="inline-flex items-center gap-2">
      <PartyPopper className="w-4 h-4 text-success shrink-0" />
      <span>{t('mirrorChyan.updateCompleteTitle')}</span>
      <span className="font-mono text-accent">{displayVersionName}</span>
    </span>
  ) : isInstallComplete ? (
    <span>
      {t('mirrorChyan.installComplete')} {displayVersionName}
    </span>
  ) : (
    <span className="inline-flex items-center gap-2">
      <span>
        {t('mirrorChyan.installUpdateTitle', {
          version: displayVersionName,
          defaultValue: `安装更新 ${displayVersionName}`,
        })}
      </span>
      {displayChannel && displayChannel !== 'stable' && (
        <span className="px-1.5 py-0.5 bg-warning/20 text-warning text-xs rounded-md font-medium">
          {displayChannel}
        </span>
      )}
    </span>
  );

  const modalDescription = isJustUpdatedMode
    ? t('mirrorChyan.updateCompleteMessage')
    : currentVersion
      ? t('mirrorChyan.installUpdateDesc', {
          version: currentVersion,
          defaultValue: `当前版本 ${currentVersion}，将通过更新包更新并重启客户端。`,
        })
      : undefined;

  return (
    <DialogFrame
      open={showInstallConfirmModal}
      onClose={handleClose}
      busy={isInstalling}
      hideCloseButton={isInstalling}
      width={560}
      closeLabel={t('common.close')}
      title={modalTitle}
      description={modalDescription}
      bodyClassName={showReleaseNotes ? 'flex flex-col min-h-[260px] max-h-[55vh]' : undefined}
      footer={
        <>
          {isJustUpdatedMode && (
            <button type="button" onClick={handleClose} className="mp-btn mp-btn-sm mp-btn-primary">
              {t('mirrorChyan.gotIt')}
            </button>
          )}

          {!isJustUpdatedMode && !isInstalling && !isInstallComplete && !isInstallFailed && (
            <button type="button" onClick={handleClose} className="mp-btn mp-btn-sm">
              {isDownloadComplete
                ? t('mirrorChyan.installLater', '稍后安装')
                : t('common.close')}
            </button>
          )}

          {!isJustUpdatedMode && isDownloading && (
            <button type="button" disabled className="mp-btn mp-btn-sm">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>{t('mirrorChyan.downloading')}</span>
            </button>
          )}

          {!isJustUpdatedMode && isDownloadComplete && installStatus === 'idle' && (
            <button
              type="button"
              onClick={handleInstall}
              className="mp-btn mp-btn-sm mp-btn-primary"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{t('mirrorChyan.installAndRestart', '立即安装并重启')}</span>
            </button>
          )}

          {!isJustUpdatedMode && isInstalling && (
            <button type="button" disabled className="mp-btn mp-btn-sm">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>{t('mirrorChyan.installing')}</span>
            </button>
          )}

          {!isJustUpdatedMode && isInstallFailed && (
            <>
              <button type="button" onClick={handleClose} className="mp-btn mp-btn-sm">
                {t('common.close')}
              </button>
              <button
                type="button"
                onClick={() => {
                  resetInstallState();
                  handleInstall();
                }}
                className="mp-btn mp-btn-sm mp-btn-primary"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>{t('mirrorChyan.retry')}</span>
              </button>
            </>
          )}
        </>
      }
    >
      {isJustUpdatedMode && (
        <div className="flex-1 flex flex-col min-h-0 gap-3">
          <div className="flex items-center gap-2.5 rounded-[8px] border border-success/30 bg-success/10 px-3 py-2 text-xs text-success shrink-0">
            <CheckCircle className="w-4 h-4 shrink-0" />
            <span>{t('mirrorChyan.updateCompleteMessage')}</span>
          </div>
          <ReleaseNotes releaseNote={displayReleaseNote} fillHeight className="flex-1" />
        </div>
      )}

      {!isJustUpdatedMode && isInstallComplete && !isExeInstaller && (
        <div className="flex flex-col items-center gap-3 py-6">
          <Loader2 className="w-10 h-10 text-accent animate-spin" />
          <p className="text-sm text-text-primary font-medium">{t('mirrorChyan.restarting')}</p>
        </div>
      )}

      {!isJustUpdatedMode && isInstallComplete && isExeInstaller && (
        <div className="flex flex-col items-center gap-3 py-6 text-center">
          <CheckCircle className="w-10 h-10 text-success" />
          <p className="text-sm text-text-primary font-medium">
            {t('mirrorChyan.installerOpened')}
          </p>
          <p className="text-xs text-text-muted">{t('mirrorChyan.installerOpenedHint')}</p>
        </div>
      )}

      {isInstallFailed && (
        <div className="flex flex-col items-center gap-3 py-6 text-center">
          <AlertCircle className="w-10 h-10 text-error" />
          <p className="text-sm text-text-primary font-medium">{t('mirrorChyan.installFailed')}</p>
          {installError && <p className="text-xs text-error break-all">{installError}</p>}
        </div>
      )}

      {isInstalling && (
        <div className="flex flex-col items-center gap-3 py-6 text-center">
          <Loader2 className="w-10 h-10 text-accent animate-spin" />
          <p className="text-sm text-text-primary font-medium">{t('mirrorChyan.installing')}</p>
          {installStage && <p className="text-xs text-text-muted">{installStage}</p>}
        </div>
      )}

      {!isJustUpdatedMode &&
        !isInstallComplete &&
        !isInstallFailed &&
        !isInstalling &&
        updateInfo && (
          <div className="flex-1 flex flex-col min-h-0 gap-3">
            <ReleaseNotes
              releaseNote={updateInfo.releaseNote}
              fillHeight
              className="flex-1"
              bgClass="bg-bg-panel/60"
            />

            {(downloadStatus === 'downloading' || downloadStatus === 'failed') && (
              <div className="pt-3 border-t border-border shrink-0">
                <DownloadProgressBar
                  downloadStatus={downloadStatus}
                  downloadProgress={downloadProgress}
                  downloadError={downloadError}
                  fileSize={updateInfo.fileSize}
                  downloadSource={updateInfo.downloadSource}
                  showActions={false}
                  onSlowDownloadHintClick={handleOpenUpdateSettings}
                />
              </div>
            )}
          </div>
        )}
    </DialogFrame>
  );
}
