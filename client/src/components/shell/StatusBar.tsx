import { useEffect, useMemo, useRef, useState, Suspense, lazy } from 'react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { useShallow } from 'zustand/react/shallow';
import { useAppStore } from '@/stores/appStore';
import { nextDailyResetCountdown } from '@/stores/accountStateStore';
import { useExplorationStore } from '@/services/explorationService';
import { ASSIST_ITEMS } from '@/components/ResidentAssistModal';
import { isTauri } from '@/utils/paths';
import { useShell } from './ShellContext';

const LazyUpdatePanel = lazy(async () => {
  const module = await import('@/components/UpdatePanel');
  return { default: module.UpdatePanel };
});

export function StatusBar() {
  const { t } = useTranslation();
  const { connectAnchorRef, connectPopoverOpen, toggleConnectPopover } = useShell();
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
    setCurrentPage,
  } = useAppStore(
    useShallow((state) => ({
      activeInstanceId: state.activeInstanceId,
      instances: state.instances,
      instanceConnectionStatus: state.instanceConnectionStatus,
      explorationSettings: state.explorationSettings,
      hotkeys: state.hotkeys,
      updateInfo: state.updateInfo,
      setCurrentPage: state.setCurrentPage,
    })),
  );

  const { enabled: assistEnabled } = useExplorationStore();

  // Display-only 30s clock matching AccountStatusActions (zero extra backend requests)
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

  const selectedCount = useMemo(
    () => ASSIST_ITEMS.filter((item) => Boolean(explorationSettings[item.key])).length,
    [explorationSettings],
  );
  const resetCountdown = nextDailyResetCountdown(now);
  const tauriRuntime = isTauri();

  return (
    <footer className="h-8 shrink-0 px-4 bg-bg-chrome border-t border-border-chrome flex items-center justify-between gap-4 text-xs text-text-secondary select-none">
      <div className="flex items-center gap-3 min-w-0">
        {/* Persistent #connection-panel anchor for OnboardingOverlay & ConnectPopover */}
        <button
          id="connection-panel"
          ref={connectAnchorRef}
          type="button"
          data-connect-trigger="true"
          onClick={(e) => toggleConnectPopover(e.currentTarget)}
          aria-expanded={connectPopoverOpen}
          className={clsx(
            'inline-flex items-center gap-1.5 h-6 px-2 -ml-2 rounded-md transition-colors truncate',
            connectPopoverOpen
              ? 'bg-[var(--mp-selected-bg)] text-text-primary'
              : 'hover:bg-bg-hover hover:text-text-primary',
          )}
        >
          <span
            className={clsx(
              'w-2 h-2 rounded-full shrink-0',
              isConnected ? 'bg-success' : isConnecting ? 'bg-accent animate-pulse' : 'bg-warning',
            )}
          />
          <span className="truncate">
            {isConnected
              ? deviceLabel
                ? `${t('controller.connected')} · ${deviceLabel}`
                : t('controller.connected')
              : isConnecting
                ? t('controller.connecting')
                : t('controller.disconnected')}
          </span>
        </button>

        {tauriRuntime && (
          <>
            <span className="w-px h-3 bg-border-strong shrink-0" aria-hidden="true" />
            <button
              type="button"
              onClick={() => setCurrentPage('assist')}
              className="inline-flex items-center gap-1.5 h-6 px-1.5 rounded-md hover:bg-bg-hover hover:text-text-primary transition-colors whitespace-nowrap"
            >
              <span>
                {t('redesign.status.assistSummary', {
                  key: dialogueHotkey,
                  state: assistEnabled ? t('redesign.status.on') : t('redesign.status.off'),
                  count: selectedCount,
                  total: ASSIST_ITEMS.length,
                })}
              </span>
            </button>
          </>
        )}
      </div>

      <div className="flex items-center gap-3 shrink-0">
        <span className="tabular-nums whitespace-nowrap">
          {t('redesign.status.dailyReset', { time: resetCountdown })}
        </span>
        {updateInfo?.hasUpdate && (
          <>
            <span className="w-px h-3 bg-border-strong shrink-0" aria-hidden="true" />
            <button
              ref={updateLinkRef}
              type="button"
              onClick={() => setShowStatusUpdatePanel((prev) => !prev)}
              className="text-accent font-medium hover:underline tabular-nums whitespace-nowrap"
            >
              {t('mirrorChyan.newVersion')} {updateInfo.versionName}
            </button>
          </>
        )}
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
