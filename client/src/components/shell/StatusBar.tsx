import { useEffect, useMemo, useRef, useState, Suspense, lazy } from 'react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { AlertTriangle, ArrowDownToLine, Loader2, Moon, Sun } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { resolveThemeMode } from '@/themes';
import { useAppStore } from '@/stores/appStore';
import { nextDailyResetCountdown } from '@/stores/accountStateStore';
import { useExplorationStore } from '@/services/explorationService';
import { applyUpdateAndRestart } from '@/services/silentUpdater';
import { ASSIST_ITEMS } from '@/components/ResidentAssistModal';
import {
  handleUpdateIndicatorAction,
  updateIndicatorState,
} from '@/components/TopBarUpdateIndicator';
import { isTauri } from '@/utils/paths';
import { useShell } from './ShellContext';

const LazyUpdatePanel = lazy(async () => {
  const module = await import('@/components/UpdatePanel');
  return { default: module.UpdatePanel };
});

export function StatusBar() {
  const { t } = useTranslation();
  const { connectAnchorRef, connectPopoverOpen, toggleConnectPopover, navigateRootPage } =
    useShell();
  const updateLinkRef = useRef<HTMLButtonElement>(null);
  const [showStatusUpdatePanel, setShowStatusUpdatePanel] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const {
    activeInstanceId,
    instances,
    instanceConnectionStatus,
    explorationSettings,
    hotkeys,
    updateInfo,
    downloadStatus,
    installStatus,
    downloadProgress,
    theme,
    setTheme,
  } = useAppStore(
    useShallow((state) => ({
      activeInstanceId: state.activeInstanceId,
      instances: state.instances,
      instanceConnectionStatus: state.instanceConnectionStatus,
      explorationSettings: state.explorationSettings,
      hotkeys: state.hotkeys,
      updateInfo: state.updateInfo,
      downloadStatus: state.downloadStatus,
      installStatus: state.installStatus,
      downloadProgress: state.downloadProgress,
      theme: state.theme,
      setTheme: state.setTheme,
    })),
  );

  const { enabled: assistEnabled } = useExplorationStore();

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const activeInstance = useMemo(
    () => instances.find((i) => i.id === activeInstanceId),
    [instances, activeInstanceId],
  );
  const connectionStatus = activeInstanceId ? instanceConnectionStatus[activeInstanceId] : undefined;
  const isConnected = connectionStatus === 'Connected';
  const isConnecting = connectionStatus === 'Connecting';

  const deviceLabel = useMemo(() => {
    const saved = activeInstance?.savedDevice;
    return (
      saved?.windowName ||
      saved?.adbDeviceName ||
      saved?.playcoverAddress ||
      (saved?.gamescopeDisplayNo !== undefined ? `gamescope-${saved.gamescopeDisplayNo}` : '')
    );
  }, [activeInstance]);

  const rawDialogueHotkey = hotkeys?.toggleDialogue || 'F9';
  const dialogueHotkey =
    rawDialogueHotkey === 'MouseX1'
      ? t('mouseKey.x1')
      : rawDialogueHotkey === 'MouseX2'
        ? t('mouseKey.x2')
        : rawDialogueHotkey === 'MouseMiddle'
          ? t('mouseKey.middle')
          : rawDialogueHotkey;

  // Count strictly from upstream ASSIST_ITEMS (never counting AssistPickupMode in globalOptionValues)
  const selectedCount = useMemo(
    () => ASSIST_ITEMS.filter((item) => Boolean(explorationSettings[item.key])).length,
    [explorationSettings],
  );
  const resetCountdown = nextDailyResetCountdown(now);
  const tauriRuntime = isTauri();
  const isDark = resolveThemeMode(theme) === 'dark';

  // Reuse upstream #166 silent updater state machine
  const updateState = tauriRuntime
    ? updateIndicatorState(downloadStatus, installStatus, updateInfo)
    : 'hidden';
  const updatePercent = Math.max(0, Math.min(100, Math.round(downloadProgress?.progress ?? 0)));
  const updateLabel =
    updateState !== 'hidden'
      ? t(`silentUpdate.${updateState}`, {
          version: updateInfo?.versionName ?? '',
          percent: updatePercent,
        })
      : '';

  const handleUpdateClick = () => {
    if (updateState === 'hidden') return;
    handleUpdateIndicatorAction(
      updateState,
      () => setShowStatusUpdatePanel((prev) => !prev),
      () => {
        setShowStatusUpdatePanel(false);
        void applyUpdateAndRestart();
      },
    );
  };

  return (
    <footer className="h-8 shrink-0 bg-bg-chrome border-t border-border-chrome flex items-stretch text-xs text-text-secondary select-none">
      {/* Left 180px block flush-aligned with DesktopSidebar seam (Scheme 1) */}
      <div className="w-[var(--mp-sidebar-width)] shrink-0 border-r border-border-chrome px-2 flex items-center min-w-0">
        <button
          id="connection-panel"
          ref={connectAnchorRef}
          type="button"
          data-connect-trigger="true"
          onClick={(e) => toggleConnectPopover(e.currentTarget)}
          aria-expanded={connectPopoverOpen}
          className={clsx(
            'w-full h-6 px-2 rounded-[6px] inline-flex items-center gap-1.5 transition-colors min-w-0 text-left',
            connectPopoverOpen
              ? 'bg-bg-elevated text-text-primary shadow-[var(--mp-shadow-ctrl)]'
              : 'hover:bg-bg-hover hover:text-text-primary',
          )}
        >
          <span
            className={clsx(
              'w-2 h-2 rounded-full shrink-0',
              isConnected ? 'bg-success' : isConnecting ? 'bg-accent animate-pulse' : 'bg-warning',
            )}
          />
          <span className="truncate font-medium">
            {isConnected
              ? deviceLabel || t('controller.connected')
              : isConnecting
                ? t('controller.connecting')
                : t('controller.disconnected')}
          </span>
        </button>
      </div>

      {/* Right main status bar zone */}
      <div className="flex-1 min-w-0 px-3 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          {tauriRuntime && (
            <button
              type="button"
              onClick={() => navigateRootPage('assist')}
              className={clsx(
                'inline-flex items-center gap-1.5 h-6 px-2 rounded-[6px] transition-colors whitespace-nowrap',
                assistEnabled
                  ? 'bg-[var(--mp-accent-soft)] text-accent font-medium'
                  : 'hover:bg-bg-hover hover:text-text-primary',
              )}
            >
              <span
                className={clsx(
                  'w-1.5 h-1.5 rounded-full shrink-0',
                  assistEnabled ? 'bg-accent' : 'bg-text-muted/60',
                )}
              />
              <span>
                {t('redesign.status.assistSummary', {
                  key: dialogueHotkey,
                  state: assistEnabled ? t('redesign.status.on') : t('redesign.status.off'),
                  count: selectedCount,
                  total: ASSIST_ITEMS.length,
                })}
              </span>
            </button>
          )}
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          {tauriRuntime && updateState !== 'hidden' && (
            <>
              <button
                ref={updateLinkRef}
                type="button"
                data-testid="statusbar-update"
                data-update-state={updateState}
                disabled={updateState === 'applying'}
                onClick={handleUpdateClick}
                title={updateLabel}
                className={clsx(
                  'inline-flex items-center gap-1.5 h-6 px-2 rounded-[6px] font-medium transition-colors whitespace-nowrap tabular-nums disabled:opacity-60',
                  updateState === 'failed'
                    ? 'text-error hover:bg-error/10'
                    : updateState === 'attention'
                      ? 'text-warning hover:bg-warning/10'
                      : updateState === 'ready'
                        ? 'bg-[var(--mp-accent-soft)] text-accent hover:bg-accent/20'
                        : 'text-accent hover:bg-bg-hover',
                )}
              >
                {updateState === 'attention' || updateState === 'failed' ? (
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                ) : updateState === 'downloading' || updateState === 'applying' ? (
                  <Loader2 className="w-3.5 h-3.5 shrink-0 animate-spin" aria-hidden="true" />
                ) : (
                  <ArrowDownToLine className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                )}
                <span>{updateLabel}</span>
              </button>
              <span className="w-px h-3 bg-border-strong shrink-0" aria-hidden="true" />
            </>
          )}

          <span className="tabular-nums whitespace-nowrap text-text-secondary">
            {t('redesign.status.dailyReset', { time: resetCountdown })}
          </span>

          <span className="w-px h-3 bg-border-strong shrink-0" aria-hidden="true" />

          <button
            type="button"
            onClick={() => setTheme(isDark ? 'light' : 'dark')}
            aria-label={isDark ? t('settings.themeLight', '浅色模式') : t('settings.themeDark', '深色模式')}
            title={isDark ? t('settings.themeLight', '浅色模式') : t('settings.themeDark', '深色模式')}
            className="w-6 h-6 rounded-[6px] inline-flex items-center justify-center text-text-secondary hover:bg-bg-hover hover:text-text-primary transition-colors"
          >
            {isDark ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      {showStatusUpdatePanel && (
        <Suspense fallback={null}>
          <LazyUpdatePanel
            onClose={() => setShowStatusUpdatePanel(false)}
            anchorRef={updateLinkRef}
          />
        </Suspense>
      )}
    </footer>
  );
}
