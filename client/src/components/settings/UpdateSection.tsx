import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ExternalLink,
  Eye,
  EyeOff,
  AlertCircle,
  AlertTriangle,
  Loader2,
  RefreshCw,
  PackageCheck,
  Bug,
} from 'lucide-react';
import clsx from 'clsx';

import { useAppStore } from '@/stores/appStore';
import {
  checkAndPrepareDownload,
  openMirrorChyanWebsite,
  downloadUpdate,
  getUpdateSavePath,
  cancelDownload,
  savePendingUpdateInfo,
  MIRRORCHYAN_ERROR_CODES,
  isDebugVersion,
} from '@/services/updateService';
import { createProxySettings, proxySettingsForUpdateDownload } from '@/services/proxyService';
import { resolveI18nText } from '@/services/contentResolver';
import { getInterfaceLangKey } from '@/i18n';
import { loggers } from '@/utils/logger';
import { isTauri } from '@/utils/paths';
import { ReleaseNotes, DownloadProgressBar } from '../UpdateInfoCard';
import { SwitchTrack } from '../ui/SwitchTrack';
import { DialogFrame } from '../ui/DialogFrame';
import { SelectDropdown } from '../ui/SelectDropdown';

export function UpdateSection({ checkTrigger }: { checkTrigger?: number }) {
  const { t } = useTranslation();
  const {
    projectInterface,
    interfaceTranslations,
    language,
    mirrorChyanSettings,
    credentialStatus,
    refreshCredentialStatus,
    saveMirrorChyanCdk,
    clearMirrorChyanCdk,
    saveMirrorChyanGithubPat,
    clearMirrorChyanGithubPat,
    setMirrorChyanChannel,
    setMirrorChyanCustomMirrors,
    setMirrorChyanCustomMirrorsOnly,
    proxySettings,
    setProxySettings,
    updateInfo,
    updateCheckLoading,
    setUpdateInfo,
    setUpdateCheckLoading,
    setShowUpdateDialog,
    downloadStatus,
    downloadProgress,
    downloadError,
    setDownloadStatus,
    setDownloadProgress,
    setDownloadSavePath,
    setDownloadError,
    resetDownloadState,
    installStatus,
    setInstallStatus,
    setShowInstallConfirmModal,
  } = useAppStore();

  const [showCdk, setShowCdk] = useState(false);
  const [showGithubPat, setShowGithubPat] = useState(false);
  const cdkInputRef = useRef<HTMLInputElement>(null);
  const [cdkInput, setCdkInput] = useState('');
  const [githubPatInput, setGithubPatInput] = useState('');
  const [savingCdk, setSavingCdk] = useState(false);
  const [savingGithubPat, setSavingGithubPat] = useState(false);
  const [credentialError, setCredentialError] = useState<string | null>(null);
  const [proxyModalOpen, setProxyModalOpen] = useState(false);
  const [showReleaseNotes, setShowReleaseNotes] = useState(false);
  const [proxyInput, setProxyInput] = useState(proxySettings?.url || '');
  const [proxyError, setProxyError] = useState(false);
  const [mirrorsInput, setMirrorsInput] = useState(
    (mirrorChyanSettings.customMirrors || []).join('\n'),
  );
  const [mirrorsError, setMirrorsError] = useState<string | null>(null);
  const [checkFailed, setCheckFailed] = useState(false);
  const lastTriggerRef = useRef(checkTrigger ?? 0);

  const langKey = getInterfaceLangKey(language);
  const translations = interfaceTranslations[langKey];

  const projectName =
    resolveI18nText(projectInterface?.label, translations) || projectInterface?.name || 'MXU';
  const hasMirrorChyan = !!projectInterface?.mirrorchyan_rid;
  const isDesktop = isTauri();
  const cdkConfigured = credentialStatus?.cdkConfigured ?? mirrorChyanSettings.cdkConfigured ?? false;
  const cdkLast4 = credentialStatus?.cdkLast4 ?? mirrorChyanSettings.cdkLast4;
  const githubPatConfigured =
    credentialStatus?.githubPatConfigured ?? mirrorChyanSettings.githubPatConfigured ?? false;
  const githubPatLast4 = credentialStatus?.githubPatLast4 ?? mirrorChyanSettings.githubPatLast4;
  const credentialStoreUnavailable = credentialStatus ? !credentialStatus.available : false;

  useEffect(() => {
    if (!isDesktop) return;
    void refreshCredentialStatus();
  }, [isDesktop, refreshCredentialStatus, projectInterface?.name]);

  const isProxyDisabled = useMemo(() => {
    return downloadStatus === 'downloading' && updateInfo?.downloadSource === 'mirrorchyan';
  }, [downloadStatus, updateInfo?.downloadSource]);

  const isDebugMode = useMemo(() => {
    return import.meta.env.DEV || isDebugVersion(projectInterface?.version);
  }, [projectInterface?.version]);

  useEffect(() => {
    if (proxySettings?.url && proxySettings.url !== proxyInput) {
      setProxyInput(proxySettings.url);
    }
  }, [proxySettings?.url]);

  useEffect(() => {
    const joined = (mirrorChyanSettings.customMirrors || []).join('\n');
    setMirrorsInput((prev) => (prev.trim() === joined.trim() ? prev : joined));
  }, [mirrorChyanSettings.customMirrors]);

  const [customMirrorsOnlyDraft, setCustomMirrorsOnlyDraft] = useState(
    Boolean(mirrorChyanSettings.customMirrorsOnly),
  );
  const checkInFlightRef = useRef(false);

  const openProxyModal = useCallback(() => {
    setProxyInput(proxySettings?.url || '');
    setProxyError(false);
    setMirrorsInput((mirrorChyanSettings.customMirrors || []).join('\n'));
    setMirrorsError(null);
    setCustomMirrorsOnlyDraft(Boolean(mirrorChyanSettings.customMirrorsOnly));
    setProxyModalOpen(true);
  }, [proxySettings?.url, mirrorChyanSettings.customMirrors, mirrorChyanSettings.customMirrorsOnly]);

  const closeProxyModal = useCallback(() => {
    setProxyModalOpen(false);
    setProxyError(false);
    setMirrorsError(null);
    setProxyInput(proxySettings?.url || '');
    setMirrorsInput((mirrorChyanSettings.customMirrors || []).join('\n'));
    setCustomMirrorsOnlyDraft(Boolean(mirrorChyanSettings.customMirrorsOnly));
  }, [proxySettings?.url, mirrorChyanSettings.customMirrors, mirrorChyanSettings.customMirrorsOnly]);

  const saveProxyAndMirrors = useCallback(() => {
    // 1. Validate proxy draft first without mutating store
    const trimmedProxy = proxyInput.trim();
    let nextProxySettings: ReturnType<typeof createProxySettings> | undefined = undefined;
    if (trimmedProxy !== '') {
      const parsedProxy = createProxySettings(trimmedProxy);
      if (!parsedProxy) {
        setProxyError(true);
        return;
      }
      nextProxySettings = parsedProxy;
    }

    // 2. Validate custom mirrors draft without mutating store
    const rawTokens = mirrorsInput
      .split(/[\r\n,;\s]+/)
      .map((item) => item.trim())
      .filter(Boolean);
    const validMirrors: string[] = [];
    const invalidMirrors: string[] = [];
    for (const token of rawTokens) {
      const normalized = token.replace(/\/+$/, '');
      try {
        const parsed = new URL(normalized);
        if (
          (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
          parsed.hostname &&
          !parsed.search &&
          !parsed.hash
        ) {
          if (!validMirrors.includes(normalized)) validMirrors.push(normalized);
        } else {
          invalidMirrors.push(token);
        }
      } catch {
        invalidMirrors.push(token);
      }
    }
    if (invalidMirrors.length > 0) {
      setMirrorsError(t('extraSettings.customMirrorsInvalid', { url: invalidMirrors[0] }));
      return;
    }

    // 3. All validations passed -> commit all 3 fields atomically
    setProxyError(false);
    setMirrorsError(null);
    setProxySettings(nextProxySettings);
    setProxyInput(nextProxySettings ? nextProxySettings.url : '');
    setMirrorChyanCustomMirrors(validMirrors);
    setMirrorsInput(validMirrors.join('\n'));
    setMirrorChyanCustomMirrorsOnly(customMirrorsOnlyDraft);
    setProxyModalOpen(false);
  }, [
    proxyInput,
    mirrorsInput,
    customMirrorsOnlyDraft,
    setProxySettings,
    setMirrorChyanCustomMirrors,
    setMirrorChyanCustomMirrorsOnly,
    t,
  ]);

  const startDownload = useCallback(
    async (targetUpdateInfo?: typeof updateInfo) => {
      const info = targetUpdateInfo || updateInfo;
      if (!info?.downloadUrl) return;

      setDownloadError(null);
      setDownloadStatus('downloading');
      setDownloadProgress({
        downloadedSize: 0,
        totalSize: info.fileSize || 0,
        speed: 0,
        progress: 0,
      });

      try {
        const savePath = await getUpdateSavePath(info.filename);
        setDownloadSavePath(savePath);

        const proxyForDownload = proxySettingsForUpdateDownload(
          info.downloadSource,
          proxySettings,
        );

        const result = await downloadUpdate({
          url: info.downloadUrl,
          savePath,
          totalSize: info.fileSize,
          sha256: info.sha256,
          proxySettings: proxyForDownload,
          onProgress: (progress) => {
            setDownloadProgress(progress);
          },
        });

        if (result.success) {
          setDownloadSavePath(result.actualSavePath);
          setDownloadError(null);
          setDownloadStatus('completed');
          savePendingUpdateInfo({
            versionName: info.versionName,
            releaseNote: info.releaseNote,
            channel: info.channel,
            downloadSavePath: result.actualSavePath,
            fileSize: info.fileSize,
            updateType: info.updateType,
            downloadSource: info.downloadSource,
            fullPackage: info.fullPackage,
            timestamp: Date.now(),
          });
        } else {
          setDownloadError(result.error || null);
          setDownloadStatus('failed');
        }
      } catch (error) {
        loggers.ui.error('下载失败:', error);
        setDownloadError(error instanceof Error ? error.message : String(error));
        setDownloadStatus('failed');
      }
    },
    [
      updateInfo,
      setDownloadStatus,
      setDownloadProgress,
      setDownloadSavePath,
      setDownloadError,
      proxySettings,
    ],
  );

  const tryMirrorChyanAfterCdkSaved = useCallback(async () => {
    const isDownloadingFromGitHub =
      downloadStatus === 'downloading' && updateInfo?.downloadSource === 'github';
    const isDownloadFailed = downloadStatus === 'failed';
    const hasUpdateButNoUrl = updateInfo?.hasUpdate && !updateInfo?.downloadUrl;
    const isPendingGitHubDownload =
      downloadStatus === 'idle' &&
      updateInfo?.hasUpdate &&
      updateInfo?.downloadUrl &&
      updateInfo?.downloadSource === 'github';
    const noUpdateInfoYet = !updateInfo && downloadStatus === 'idle';

    const shouldTryMirrorChyan =
      projectInterface?.mirrorchyan_rid &&
      (isDownloadingFromGitHub ||
        isDownloadFailed ||
        hasUpdateButNoUrl ||
        isPendingGitHubDownload ||
        noUpdateInfoYet);

    if (!shouldTryMirrorChyan) return;

    if (isDownloadingFromGitHub) {
      await cancelDownload();
    }
    resetDownloadState();
    setUpdateCheckLoading(true);
    try {
      const result = await checkAndPrepareDownload({
        resourceId: projectInterface!.mirrorchyan_rid!,
        currentVersion: projectInterface!.version || '',
        channel: mirrorChyanSettings.channel,
        userAgent: 'MaaPetit',
        githubUrl: projectInterface!.github,
        proxyUrl: proxySettings?.url,
        projectName: projectInterface!.name,
      });

      if (result) {
        setUpdateInfo(result);
        if (result.hasUpdate && result.downloadUrl) {
          await startDownload(result);
        }
      }
    } catch {
      // ignore
    } finally {
      setUpdateCheckLoading(false);
    }
  }, [
    downloadStatus,
    updateInfo,
    projectInterface,
    proxySettings,
    mirrorChyanSettings.channel,
    resetDownloadState,
    setUpdateCheckLoading,
    setUpdateInfo,
    startDownload,
  ]);

  const credentialErrorMessage = useCallback((error: unknown) => {
    return error instanceof Error ? error.message : String(error);
  }, []);

  const handleSaveCdk = useCallback(async () => {
    const value = cdkInput.trim();
    if (!value) return;
    const wasConfigured =
      credentialStatus?.cdkConfigured ?? mirrorChyanSettings.cdkConfigured ?? false;
    setSavingCdk(true);
    setCredentialError(null);
    try {
      await saveMirrorChyanCdk(value);
      setCdkInput('');
      if (!wasConfigured) {
        await tryMirrorChyanAfterCdkSaved();
      }
    } catch (error) {
      setCredentialError(
        t('mirrorChyan.credentialSaveFailed', { error: credentialErrorMessage(error) }),
      );
    } finally {
      setSavingCdk(false);
    }
  }, [
    cdkInput,
    credentialStatus?.cdkConfigured,
    mirrorChyanSettings.cdkConfigured,
    saveMirrorChyanCdk,
    tryMirrorChyanAfterCdkSaved,
    t,
    credentialErrorMessage,
  ]);

  const handleClearCdk = useCallback(async () => {
    setSavingCdk(true);
    setCredentialError(null);
    try {
      await clearMirrorChyanCdk();
      setCdkInput('');
    } catch (error) {
      setCredentialError(
        t('mirrorChyan.credentialSaveFailed', { error: credentialErrorMessage(error) }),
      );
    } finally {
      setSavingCdk(false);
    }
  }, [clearMirrorChyanCdk, t, credentialErrorMessage]);

  const handleSaveGithubPat = useCallback(async () => {
    const value = githubPatInput.trim();
    if (!value) return;
    setSavingGithubPat(true);
    setCredentialError(null);
    try {
      await saveMirrorChyanGithubPat(value);
      setGithubPatInput('');
    } catch (error) {
      setCredentialError(
        t('mirrorChyan.credentialSaveFailed', { error: credentialErrorMessage(error) }),
      );
    } finally {
      setSavingGithubPat(false);
    }
  }, [githubPatInput, saveMirrorChyanGithubPat, t, credentialErrorMessage]);

  const handleClearGithubPat = useCallback(async () => {
    setSavingGithubPat(true);
    setCredentialError(null);
    try {
      await clearMirrorChyanGithubPat();
      setGithubPatInput('');
    } catch (error) {
      setCredentialError(
        t('mirrorChyan.credentialSaveFailed', { error: credentialErrorMessage(error) }),
      );
    } finally {
      setSavingGithubPat(false);
    }
  }, [clearMirrorChyanGithubPat, t, credentialErrorMessage]);

  const handleInstallNow = useCallback(() => {
    setShowInstallConfirmModal(true);
    setInstallStatus('installing');
  }, [setShowInstallConfirmModal, setInstallStatus]);

  const handleScrollToCdkInput = useCallback(() => {
    cdkInputRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, []);

  const errorText = useMemo(() => {
    if (!updateInfo?.errorCode) return null;
    const code = updateInfo.errorCode;
    if (code < 0) return t('mirrorChyan.errors.negative');
    const knownCodes = [1001, 7001, 7002, 7003, 7004, 7005, 8001, 8002, 8003, 8004, 1];
    if (knownCodes.includes(code)) return t(`mirrorChyan.errors.${code}`);
    return t('mirrorChyan.errors.unknown', { code, message: updateInfo.errorMessage || '' });
  }, [updateInfo?.errorCode, updateInfo?.errorMessage, t]);

  const isCdkError = useMemo(() => {
    if (!updateInfo?.errorCode) return false;
    const cdkErrorCodes: number[] = [
      MIRRORCHYAN_ERROR_CODES.KEY_EXPIRED,
      MIRRORCHYAN_ERROR_CODES.KEY_INVALID,
      MIRRORCHYAN_ERROR_CODES.RESOURCE_QUOTA_EXHAUSTED,
      MIRRORCHYAN_ERROR_CODES.KEY_MISMATCHED,
      MIRRORCHYAN_ERROR_CODES.KEY_BLOCKED,
    ];
    return cdkErrorCodes.includes(updateInfo.errorCode);
  }, [updateInfo?.errorCode]);

  const githubErrorText = useMemo(() => {
    const code = updateInfo?.githubError?.code;
    if (code === 'rate_limited') return t('mirrorChyan.githubRateLimited');
    if (code === 'unauthorized') return t('mirrorChyan.githubTokenInvalid');
    return null;
  }, [updateInfo?.githubError?.code, t]);

  const handleCheckUpdate = useCallback(async () => {
    if (
      checkInFlightRef.current ||
      updateCheckLoading ||
      downloadStatus === 'downloading'
    ) {
      return;
    }
    if (!(projectInterface?.mirrorchyan_rid || projectInterface?.github) || !projectInterface?.version) {
      return;
    }
    if (import.meta.env.DEV) return;
    checkInFlightRef.current = true;
    setCheckFailed(false);
    setUpdateCheckLoading(true);
    try {
      const result = await checkAndPrepareDownload({
        resourceId: projectInterface.mirrorchyan_rid || '',
        currentVersion: projectInterface.version,
        channel: mirrorChyanSettings.channel,
        userAgent: 'MaaPetit',
        githubUrl: projectInterface.github,
        proxyUrl: proxySettings?.url,
        projectName: projectInterface.name,
      });

      if (result) {
        setUpdateInfo(result);
        if (result.hasUpdate) {
          if (result.downloadUrl && useAppStore.getState().downloadStatus !== 'downloading') {
            void startDownload(result);
          }
          setShowUpdateDialog(true);
        }
      } else {
        setCheckFailed(true);
      }
    } catch {
      setCheckFailed(true);
    } finally {
      checkInFlightRef.current = false;
      setUpdateCheckLoading(false);
    }
  }, [
    updateCheckLoading,
    downloadStatus,
    projectInterface,
    mirrorChyanSettings.channel,
    proxySettings?.url,
    setUpdateCheckLoading,
    setUpdateInfo,
    setShowUpdateDialog,
    startDownload,
  ]);

  useEffect(() => {
    if (checkTrigger && checkTrigger !== lastTriggerRef.current) {
      lastTriggerRef.current = checkTrigger;
      void handleCheckUpdate();
    }
  }, [checkTrigger, handleCheckUpdate]);

  if (!(projectInterface?.mirrorchyan_rid || projectInterface?.github)) {
    return null;
  }

  const customMirrorCount = mirrorChyanSettings.customMirrors?.length ?? 0;
  const proxySummary = [
    proxySettings?.url ? `代理: ${proxySettings.url}` : '未配置代理',
    customMirrorCount > 0 ? `已启用 ${customMirrorCount} 个自定义镜像` : '未配置自定义镜像',
    `仅用自定义镜像: ${mirrorChyanSettings.customMirrorsOnly ? '开' : '关'}`,
  ].join(' · ');

  return (
    <section id="section-update" className="space-y-3 scroll-mt-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-[15px] font-semibold text-text-primary">软件更新与系统凭据</h2>
        {!updateInfo?.hasUpdate && !isDebugMode && (
          <button
            type="button"
            onClick={() => void handleCheckUpdate()}
            disabled={updateCheckLoading || downloadStatus === 'downloading'}
            className="mp-btn mp-btn-sm md:hidden"
          >
            {updateCheckLoading ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <RefreshCw className="w-3.5 h-3.5" />
            )}
            <span>{updateCheckLoading ? t('mirrorChyan.checking') : t('mirrorChyan.checkUpdate')}</span>
          </button>
        )}
      </div>

      {/* Alerts */}
      {credentialError && (
        <div className="flex items-start gap-2 rounded-[8px] border border-error/30 bg-error/10 px-3 py-2 text-xs text-error">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{credentialError}</span>
        </div>
      )}
      {credentialStoreUnavailable && (
        <div className="flex items-start gap-2 rounded-[8px] border border-error/30 bg-error/10 px-3 py-2 text-xs text-error">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>
            {t('mirrorChyan.credentialStoreUnavailable', {
              error: credentialStatus?.error || t('common.error'),
            })}
          </span>
        </div>
      )}
      {credentialStatus?.legacyPending && (
        <div className="flex items-start gap-2 rounded-[8px] border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{t('mirrorChyan.credentialLegacyPending')}</span>
        </div>
      )}

      {/* Soft blue update available banner (05g) */}
      {updateInfo?.hasUpdate && (
        <div className="rounded-[10px] border border-[var(--mp-selected-border)] bg-[var(--mp-accent-soft)] px-4 py-3 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-[14px] font-semibold text-text-primary">
                <span>{t('mirrorChyan.newVersion')}</span>
                <span className="font-mono text-accent">{updateInfo.versionName}</span>
                {updateInfo.channel && updateInfo.channel !== 'stable' && (
                  <span className="rounded px-1.5 py-0.5 bg-warning/20 text-warning text-[11px] font-medium">
                    {updateInfo.channel}
                  </span>
                )}
              </div>
              <p className="text-xs text-text-secondary mt-0.5">
                {t('mirrorChyan.currentVersion')} {projectInterface?.version || '—'} ·{' '}
                {updateInfo.downloadSource === 'mirrorchyan'
                  ? t('mirrorChyan.sourceMirror', 'Mirror酱高速线路')
                  : t('mirrorChyan.sourceGithub', 'GitHub 线路')}
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {updateInfo.releaseNote && (
                <button
                  type="button"
                  onClick={() => setShowReleaseNotes((v) => !v)}
                  className="mp-btn mp-btn-sm"
                >
                  {showReleaseNotes
                    ? t('mirrorChyan.hideReleaseNotes', '收起更新日志')
                    : t('mirrorChyan.viewReleaseNotes', '查看更新日志')}
                </button>
              )}
              {downloadStatus === 'completed' && installStatus === 'idle' ? (
                <button
                  type="button"
                  onClick={handleInstallNow}
                  className="mp-btn mp-btn-sm mp-btn-primary"
                >
                  <PackageCheck className="w-3.5 h-3.5" />
                  <span>{t('mirrorChyan.installNow')}</span>
                </button>
              ) : downloadStatus === 'downloading' ? (
                <span className="mp-btn mp-btn-sm opacity-75">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>{t('mirrorChyan.downloading')}</span>
                </span>
              ) : (
                <button
                  type="button"
                  disabled={!updateInfo.downloadUrl}
                  onClick={() => void startDownload()}
                  className="mp-btn mp-btn-sm mp-btn-primary"
                >
                  {t('mirrorChyan.downloadAndInstall', '下载并安装')}
                </button>
              )}
            </div>
          </div>

          {showReleaseNotes && updateInfo.releaseNote && (
            <ReleaseNotes
              releaseNote={updateInfo.releaseNote}
              collapsibleTitle={false}
              maxHeightClass="max-h-36"
              bgClass="bg-bg-elevated"
              textSizeClass="text-xs"
            />
          )}

          {updateInfo.downloadUrl && downloadStatus !== 'idle' && (
            <DownloadProgressBar
              downloadStatus={downloadStatus}
              downloadProgress={downloadProgress}
              downloadError={downloadError}
              fileSize={updateInfo.fileSize}
              downloadSource={updateInfo.downloadSource}
              onInstallClick={handleInstallNow}
              onRetryClick={() => {
                resetDownloadState();
                void startDownload();
              }}
              progressBgClass="bg-bg-elevated"
              onSlowDownloadHintClick={handleScrollToCdkInput}
            />
          )}

          {updateInfo.errorCode && errorText && (
            <div
              className={clsx(
                'flex items-start gap-2 rounded-[8px] px-2.5 py-2 text-xs',
                isCdkError ? 'bg-warning/10 text-warning' : 'bg-error/10 text-error',
              )}
            >
              <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
              <span>{errorText}</span>
            </div>
          )}
        </div>
      )}

      {isDebugMode && !updateInfo?.hasUpdate && (
        <div className="flex items-center gap-2 rounded-[8px] border border-border bg-bg-panel px-3 py-2 text-xs text-text-muted">
          <Bug className="w-3.5 h-3.5 text-warning shrink-0" />
          <span>{t('mirrorChyan.debugModeNotice')}</span>
        </div>
      )}

      {!updateCheckLoading &&
        updateInfo &&
        !updateInfo.hasUpdate &&
        !updateInfo.errorCode &&
        !githubErrorText && (
          <p className="text-xs text-text-muted">
            {t('mirrorChyan.upToDate', { version: updateInfo.versionName })}
          </p>
        )}

      {checkFailed && !updateCheckLoading && (
        <div className="flex items-start gap-2 rounded-[8px] border border-error/30 bg-error/10 px-3 py-2 text-xs text-error">
          <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
          <div>
            <p>{t('mirrorChyan.checkFailed')}</p>
            <p className="opacity-80 mt-0.5">{t('mirrorChyan.checkFailedHint')}</p>
          </div>
        </div>
      )}

      {updateInfo && !updateInfo.hasUpdate && (errorText || githubErrorText) && (
        <div className="flex items-start gap-2 rounded-[8px] border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning">
          <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
          <span>{errorText || githubErrorText}</span>
        </div>
      )}

      {/* Hairline settings rows (05g) */}
      <div>
        {hasMirrorChyan && (
          <div className="mp-s-row">
            <div className="min-w-0">
              <div className="mp-s-label">{t('mirrorChyan.channel')}</div>
              <p className="mp-s-desc">正式版优先可靠，公测版可提前体验新功能</p>
            </div>
            <div className="mp-s-ctrl">
              <SelectDropdown
                value={mirrorChyanSettings.channel}
                ariaLabel={t('mirrorChyan.channel')}
                className="w-36"
                triggerClassName="!h-8"
                minMenuWidth={150}
                onChange={(val) =>
                  setMirrorChyanChannel(val as 'stable' | 'beta')
                }
                options={[
                  { value: 'stable', label: t('mirrorChyan.channelStable') },
                  { value: 'beta', label: t('mirrorChyan.channelBeta') },
                ]}
              />
            </div>
          </div>
        )}

        {hasMirrorChyan && (
          <div className="mp-s-row">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="mp-s-label">{t('mirrorChyan.cdk')}</span>
                {cdkConfigured && (
                  <span className="rounded-full bg-[var(--mp-accent-soft)] px-2 py-0.5 text-[11px] font-medium text-accent tabular-nums">
                    {cdkLast4
                      ? t('mirrorChyan.cdkSaved', { last4: cdkLast4 })
                      : t('mirrorChyan.credentialConfigured')}
                  </span>
                )}
              </div>
              <p className="mp-s-desc">
                {t('mirrorChyan.cdkHintAfterLink', { projectName })}
              </p>
              <button
                type="button"
                onClick={() => openMirrorChyanWebsite('maapetit_settings')}
                className="mt-1 inline-flex items-center gap-1 text-xs text-accent hover:underline"
              >
                <span>{t('mirrorChyan.getCdk')}</span>
                <ExternalLink className="w-3 h-3" />
              </button>
            </div>
            <div className="mp-s-ctrl flex-wrap">
              {isDesktop ? (
                <>
                  <div className="relative">
                    <input
                      ref={cdkInputRef}
                      type={showCdk ? 'text' : 'password'}
                      value={cdkInput}
                      onChange={(e) => setCdkInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void handleSaveCdk();
                      }}
                      placeholder={t('mirrorChyan.cdkPlaceholder')}
                      autoComplete="off"
                      spellCheck={false}
                      className="mp-input !h-8 w-44 pr-8 text-xs"
                    />
                    <button
                      type="button"
                      onClick={() => setShowCdk((v) => !v)}
                      aria-label={showCdk ? '隐藏 CDK' : '显示 CDK'}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-text-muted hover:text-text-primary"
                    >
                      {showCdk ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleSaveCdk()}
                    disabled={!cdkInput.trim() || savingCdk}
                    className="mp-btn mp-btn-sm"
                  >
                    {savingCdk && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    <span>{t('common.save')}</span>
                  </button>
                  {cdkConfigured && (
                    <button
                      type="button"
                      onClick={() => void handleClearCdk()}
                      disabled={savingCdk}
                      className="mp-btn mp-btn-sm mp-btn-ghost !text-error"
                    >
                      {t('common.delete')}
                    </button>
                  )}
                </>
              ) : (
                <span className="text-xs text-text-muted">
                  {t('mirrorChyan.credentialDesktopOnly')}
                </span>
              )}
            </div>
          </div>
        )}

        {/* GitHub Token */}
        <div className="mp-s-row">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="mp-s-label">{t('mirrorChyan.githubToken')}</span>
              {githubPatConfigured && (
                <span className="rounded-full bg-[var(--mp-accent-soft)] px-2 py-0.5 text-[11px] font-medium text-accent tabular-nums">
                  {githubPatLast4
                    ? t('mirrorChyan.githubTokenSaved', { last4: githubPatLast4 })
                    : t('mirrorChyan.credentialConfigured')}
                </span>
              )}
            </div>
            <p className="mp-s-desc">{t('mirrorChyan.githubTokenHint')}</p>
          </div>
          <div className="mp-s-ctrl flex-wrap">
            {isDesktop ? (
              <>
                <div className="relative">
                  <input
                    type={showGithubPat ? 'text' : 'password'}
                    value={githubPatInput}
                    onChange={(e) => setGithubPatInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void handleSaveGithubPat();
                    }}
                    placeholder={t('mirrorChyan.githubTokenPlaceholder')}
                    autoComplete="off"
                    spellCheck={false}
                    className="mp-input !h-8 w-44 pr-8 text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => setShowGithubPat((v) => !v)}
                    aria-label={showGithubPat ? '隐藏 Token' : '显示 Token'}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-text-muted hover:text-text-primary"
                  >
                    {showGithubPat ? (
                      <EyeOff className="w-3.5 h-3.5" />
                    ) : (
                      <Eye className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => void handleSaveGithubPat()}
                  disabled={!githubPatInput.trim() || savingGithubPat}
                  className="mp-btn mp-btn-sm"
                >
                  {savingGithubPat && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>{t('common.save')}</span>
                </button>
                {githubPatConfigured && (
                  <button
                    type="button"
                    onClick={() => void handleClearGithubPat()}
                    disabled={savingGithubPat}
                    className="mp-btn mp-btn-sm mp-btn-ghost !text-error"
                  >
                    {t('common.delete')}
                  </button>
                )}
              </>
            ) : (
              <span className="text-xs text-text-muted">
                {t('mirrorChyan.credentialDesktopOnly')}
              </span>
            )}
          </div>
        </div>

        {/* Proxy & Custom Mirrors modal trigger row (05g -> 05h) */}
        {!isProxyDisabled && (
          <div className="mp-s-row">
            <div className="min-w-0">
              <div className="mp-s-label">网络代理与自定义 GitHub 镜像</div>
              <p className="mp-s-desc truncate">{proxySummary}</p>
            </div>
            <div className="mp-s-ctrl">
              <button
                type="button"
                onClick={openProxyModal}
                className="mp-btn mp-btn-sm"
              >
                {t('extraSettings.configureProxyMirrors', '配置代理与镜像')}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Proxy & Custom GitHub Mirrors DialogFrame Modal (05h) */}
      <DialogFrame
        open={proxyModalOpen}
        onClose={closeProxyModal}
        width={520}
        title={t('extraSettings.proxyAndMirrorsTitle', '网络代理与自定义 GitHub 镜像')}
        description={t('extraSettings.proxyAndMirrorsDesc', '来自「设置 › 更新与关于」（保存时自动校验 URL 格式）')}
        closeLabel={t('common.close')}
        bodyClassName="space-y-4"
        footer={
          <>
            <button
              type="button"
              onClick={closeProxyModal}
              className="mp-btn mp-btn-sm"
            >
              {t('common.cancel')}
            </button>
            <button
              type="button"
              onClick={saveProxyAndMirrors}
              className="mp-btn mp-btn-sm mp-btn-primary"
            >
              {t('common.save')}
            </button>
          </>
        }
      >
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="font-medium text-text-primary">{t('proxy.title')}</span>
            <span className="text-text-muted">留空则直连或跟随系统</span>
          </div>
          <input
            type="text"
            value={proxyInput}
            onChange={(e) => {
              setProxyInput(e.target.value);
              setProxyError(false);
            }}
            placeholder={t('proxy.urlPlaceholder')}
            className={clsx('mp-input w-full', proxyError && '!border-error')}
          />
          {proxyError ? (
            <p className="text-xs text-error flex items-center gap-1">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              <span>{t('proxy.invalid')}</span>
            </p>
          ) : (
            <p className="text-[11px] text-text-muted leading-4">{t('proxy.urlHint')}</p>
          )}
        </div>

        <div className="space-y-1.5 pt-2 border-t border-border">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="font-medium text-text-primary">
              {t('extraSettings.customMirrorsTitle')}
            </span>
            {customMirrorCount > 0 && (
              <span className="text-text-muted tabular-nums">
                {t('extraSettings.customMirrorsCount', { count: customMirrorCount })}
              </span>
            )}
          </div>
          <textarea
            rows={3}
            value={mirrorsInput}
            onChange={(e) => {
              setMirrorsInput(e.target.value);
              setMirrorsError(null);
            }}
            placeholder={t('extraSettings.customMirrorsPlaceholder')}
            className={clsx(
              'mp-input !h-auto w-full py-2 font-mono text-xs resize-y leading-5',
              mirrorsError && '!border-error',
            )}
          />
          {mirrorsError ? (
            <p className="text-xs text-error flex items-center gap-1">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              <span>{mirrorsError}</span>
            </p>
          ) : (
            <p className="text-[11px] text-text-muted leading-4">
              {t('extraSettings.customMirrorsHint')}
            </p>
          )}
        </div>

        <div className="pt-2 border-t border-border">
          <label className="flex cursor-pointer items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-[13px] font-medium text-text-primary">
                {t('extraSettings.customMirrorsOnly')}
              </div>
              <p className="text-[11.5px] text-text-muted mt-0.5 leading-4">
                {t('extraSettings.customMirrorsOnlyHint')}
              </p>
            </div>
            <input
              type="checkbox"
              role="switch"
              className="peer sr-only"
              checked={customMirrorsOnlyDraft}
              onChange={(e) => setCustomMirrorsOnlyDraft(e.target.checked)}
            />
            <SwitchTrack checked={customMirrorsOnlyDraft} />
          </label>
          {customMirrorsOnlyDraft &&
            mirrorsInput
              .split(/[\r\n,;\s]+/)
              .map((item) => item.trim())
              .filter(Boolean).length === 0 && (
              <p className="mt-1.5 text-xs text-warning flex items-center gap-1">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span>{t('extraSettings.customMirrorsEmptyWarn')}</span>
              </p>
            )}
        </div>
      </DialogFrame>
    </section>
  );
}
