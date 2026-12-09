import { Suspense, useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useAppStore } from '@/stores/appStore';
import { BackgroundOverlay } from '@/components/BackgroundOverlay';
import { ConnectionLostOverlay } from '@/components/app/ConnectionLostOverlay';
import { WebUIBetaBanner } from '@/components/app/WebUIBetaBanner';
import { TitleBar } from '@/components/TitleBar';
import { Toolbar } from '@/components/Toolbar';
import { ConnectionPanel } from '@/components/ConnectionPanel';
import { CropWorkbenchModal } from '@/components/CropWorkbenchModal';
import { FlowerWorkbenchModal } from '@/components/FlowerWorkbenchModal';
import { CookingWorkbenchModal } from '@/components/CookingWorkbenchModal';
import { ResidentAssistModal } from '@/components/ResidentAssistModal';
import { isTauri } from '@/utils/paths';
import { DesktopSidebar } from './DesktopSidebar';
import { StatusBar } from './StatusBar';
import { ConnectPopover } from './ConnectPopover';
import { useShell } from './ShellContext';

export interface DesktopAppShellProps {
  backgroundImageDataUrl?: string;
  backgroundOpacity: number;
  topBanner?: ReactNode;
  globalModals: ReactNode;
  mainWorkspace: ReactNode;
  aggregatorView: ReactNode;
  statisticsView: ReactNode;
  settingsView: ReactNode;
  toaster: ReactNode;
}

export function DesktopAppShell({
  backgroundImageDataUrl,
  backgroundOpacity,
  topBanner,
  globalModals,
  mainWorkspace,
  aggregatorView,
  statisticsView,
  settingsView,
  toaster,
}: DesktopAppShellProps) {
  const { t } = useTranslation();
  const currentPage = useAppStore((s) => s.currentPage);
  const setCurrentPage = useAppStore((s) => s.setCurrentPage);
  const rawDialogueHotkey = useAppStore((s) => s.hotkeys?.toggleDialogue || 'F9');

  const {
    showAddTaskPanel,
    toggleAddTaskPanel,
    toolbarSlotEl,
    connectionSlotEl,
    cropInitialTab,
    flowerJumpTarget,
    openFlowerPage,
    clearFlowerJumpTarget,
  } = useShell();

  const dialogueHotkey =
    rawDialogueHotkey === 'MouseX1'
      ? t('mouseKey.x1')
      : rawDialogueHotkey === 'MouseX2'
        ? t('mouseKey.x2')
        : rawDialogueHotkey === 'MouseMiddle'
          ? t('mouseKey.middle')
          : rawDialogueHotkey;

  const [visitedWorkbenches, setVisitedWorkbenches] = useState<{
    crop: boolean;
    flower: boolean;
    cooking: boolean;
  }>(() => ({
    crop: currentPage === 'crop',
    flower: currentPage === 'flower',
    cooking: currentPage === 'cooking',
  }));

  useEffect(() => {
    if (currentPage === 'crop' || currentPage === 'flower' || currentPage === 'cooking') {
      setVisitedWorkbenches((prev) =>
        prev[currentPage] ? prev : { ...prev, [currentPage]: true },
      );
    }
  }, [currentPage]);

  const returnToMain = () => {
    clearFlowerJumpTarget();
    setCurrentPage('main');
  };

  const renderMainRoute = () => {
    switch (currentPage) {
      case 'aggregator':
        return (
          <Suspense
            fallback={
              <div
                className="flex-1 min-h-0 flex items-center justify-center bg-bg-canvas text-text-secondary"
                role="status"
              >
                {t('common.loading')}
              </div>
            }
          >
            {aggregatorView}
          </Suspense>
        );
      case 'statistics':
        return <Suspense fallback={null}>{statisticsView}</Suspense>;
      case 'settings':
        return <Suspense fallback={null}>{settingsView}</Suspense>;
      case 'crop':
      case 'flower':
      case 'cooking':
        return null;
      case 'assist':
        return isTauri() ? (
          <ResidentAssistModal
            open
            variant="page"
            onClose={returnToMain}
            hotkeyLabel={dialogueHotkey}
          />
        ) : (
          mainWorkspace
        );
      default:
        return mainWorkspace;
    }
  };

  return (
    <div
      className={`h-full w-full flex flex-col overflow-hidden bg-bg-canvas relative ${backgroundImageDataUrl ? 'has-background-image' : ''}`}
    >
      <BackgroundOverlay imageDataUrl={backgroundImageDataUrl} opacity={backgroundOpacity} />

      <ConnectionLostOverlay />

      {/* Viewport-pinned window chrome: stays 100% aligned to real window edges even when workspace scrolls horizontally */}
      <div className="relative z-[200] shrink-0">
        <TitleBar />
        <WebUIBetaBanner />
        {topBanner}
      </div>

      {/*
        Single persistent desktop hosts:
        - Toolbar keeps taskStartService, scheduleService, global hotkeys and preflight/permission modals alive across ALL pages.
        - ConnectionPanel keeps active-instance auto-reconnect alive even while ConnectPopover is closed.
      */}
      <Toolbar
        headless
        hideCollapseAll
        desktopHeaderMode
        showAddPanel={showAddTaskPanel}
        onToggleAddPanel={toggleAddTaskPanel}
        portalTarget={currentPage === 'main' ? toolbarSlotEl : null}
      />
      <ConnectionPanel
        headless
        forceExpanded
        panelId={null}
        portalTarget={connectionSlotEl}
      />

      <div className="relative z-10 flex-1 min-h-0 w-full overflow-x-auto overflow-y-hidden">
        <div className="h-full min-w-[768px] flex flex-col min-h-0">
          <div className="flex-1 min-h-0 flex relative overflow-hidden">
            <DesktopSidebar />
            <main className="flex-1 min-w-0 flex flex-col bg-bg-canvas overflow-hidden relative">
              {renderMainRoute()}
              {visitedWorkbenches.crop && (
                <CropWorkbenchModal
                  open={currentPage === 'crop'}
                  variant="page"
                  onClose={returnToMain}
                  initialTab={cropInitialTab}
                  onJumpToFlower={(family, color) => openFlowerPage({ family, color })}
                />
              )}
              {visitedWorkbenches.flower && (
                <FlowerWorkbenchModal
                  open={currentPage === 'flower'}
                  variant="page"
                  onClose={returnToMain}
                  initialTarget={flowerJumpTarget}
                  onConsumeInitialTarget={clearFlowerJumpTarget}
                />
              )}
              {visitedWorkbenches.cooking && (
                <CookingWorkbenchModal
                  open={currentPage === 'cooking'}
                  variant="page"
                  onClose={returnToMain}
                />
              )}
            </main>
          </div>

          <StatusBar />
        </div>
      </div>

      <ConnectPopover />

      {/* Global blocking modals sit above ConnectPopover and z-[145] portaled connection menus, below z-[150] DialogFrame. */}
      <div className="relative z-[148]">{globalModals}</div>

      {toaster}
    </div>
  );
}
