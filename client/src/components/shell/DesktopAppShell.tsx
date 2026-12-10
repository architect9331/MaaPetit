import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useAppStore } from '@/stores/appStore';
import { BackgroundOverlay } from '@/components/BackgroundOverlay';
import { ConnectionLostOverlay } from '@/components/app/ConnectionLostOverlay';
import { WebUIBetaBanner } from '@/components/app/WebUIBetaBanner';
import { TitleBar } from '@/components/TitleBar';
import { Toolbar } from '@/components/Toolbar';
import { ConnectionPanel } from '@/components/ConnectionPanel';
import { ResidentAssistModal } from '@/components/ResidentAssistModal';
import { isTauri } from '@/utils/paths';
import { DesktopSidebar } from './DesktopSidebar';
import { StatusBar } from './StatusBar';
import { ConnectPopover } from './ConnectPopover';
import { useShell } from './ShellContext';

const CropWorkbenchModal = lazy(() =>
  import('@/components/CropWorkbenchModal').then((m) => ({ default: m.CropWorkbenchModal })),
);
const FlowerWorkbenchModal = lazy(() =>
  import('@/components/FlowerWorkbenchModal').then((m) => ({ default: m.FlowerWorkbenchModal })),
);
const CookingWorkbenchModal = lazy(() =>
  import('@/components/CookingWorkbenchModal').then((m) => ({ default: m.CookingWorkbenchModal })),
);
const NeighborWorkbenchModal = lazy(() =>
  import('@/components/NeighborWorkbenchModal').then((m) => ({
    default: m.NeighborWorkbenchModal,
  })),
);
const CreatureWorkbenchModal = lazy(() =>
  import('@/components/CreatureWorkbenchModal').then((m) => ({
    default: m.CreatureWorkbenchModal,
  })),
);
const StarseaWorkbenchModal = lazy(() =>
  import('@/components/StarseaWorkbenchModal').then((m) => ({
    default: m.StarseaWorkbenchModal,
  })),
);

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

type WorkbenchKey = 'crop' | 'flower' | 'cooking' | 'neighbor' | 'creature' | 'starsea';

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
    cookingJumpRecipeId,
    openCookingPage,
    clearCookingJumpRecipeId,
    neighborJumpId,
    openNeighborPage,
    clearNeighborJumpId,
    creatureJumpId,
    openCreaturePage,
    clearCreatureJumpId,
    starseaJumpTarget,
    openStarseaPage,
    clearStarseaJumpTarget,
    clearBackStack,
  } = useShell();

  const dialogueHotkey =
    rawDialogueHotkey === 'MouseX1'
      ? t('mouseKey.x1')
      : rawDialogueHotkey === 'MouseX2'
        ? t('mouseKey.x2')
        : rawDialogueHotkey === 'MouseMiddle'
          ? t('mouseKey.middle')
          : rawDialogueHotkey;

  const [visitedWorkbenches, setVisitedWorkbenches] = useState<Record<WorkbenchKey, boolean>>(
    () => ({
      crop: currentPage === 'crop',
      flower: currentPage === 'flower',
      cooking: currentPage === 'cooking',
      neighbor: currentPage === 'neighbor',
      creature: currentPage === 'creature',
      starsea: currentPage === 'starsea',
    }),
  );

  useEffect(() => {
    if (
      currentPage === 'crop' ||
      currentPage === 'flower' ||
      currentPage === 'cooking' ||
      currentPage === 'neighbor' ||
      currentPage === 'creature' ||
      currentPage === 'starsea'
    ) {
      setVisitedWorkbenches((prev) =>
        prev[currentPage] ? prev : { ...prev, [currentPage]: true },
      );
    }
  }, [currentPage]);

  const returnToMain = () => {
    clearFlowerJumpTarget();
    clearCookingJumpRecipeId();
    clearNeighborJumpId();
    clearCreatureJumpId();
    clearStarseaJumpTarget();
    clearBackStack();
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
      case 'assist':
        return (
          <>
            {mainWorkspace}
            {isTauri() && (
              <ResidentAssistModal open onClose={returnToMain} hotkeyLabel={dialogueHotkey} />
            )}
          </>
        );
      default:
        return mainWorkspace;
    }
  };

  const loadingFallback = (
    <div
      className="flex-1 min-h-0 flex items-center justify-center bg-bg-canvas text-text-secondary"
      role="status"
    >
      {t('handbook.loading')}
    </div>
  );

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
              <Suspense fallback={currentPage === 'crop' ? loadingFallback : null}>
                {visitedWorkbenches.crop && (
                  <CropWorkbenchModal
                    open={currentPage === 'crop'}
                    onClose={returnToMain}
                    initialTab={cropInitialTab}
                    onJumpToFlower={(family, color) =>
                      openFlowerPage({ family, color, openDetail: true })
                    }
                    onJumpToRecipe={(id) => openCookingPage(id)}
                  />
                )}
              </Suspense>
              <Suspense fallback={currentPage === 'flower' ? loadingFallback : null}>
                {visitedWorkbenches.flower && (
                  <FlowerWorkbenchModal
                    open={currentPage === 'flower'}
                    onClose={returnToMain}
                    initialTarget={flowerJumpTarget}
                    onJumpToNeighbor={(id) => openNeighborPage(id)}
                    onJumpToStarsea={(id) => openStarseaPage({ id })}
                  />
                )}
              </Suspense>
              <Suspense fallback={currentPage === 'cooking' ? loadingFallback : null}>
                {visitedWorkbenches.cooking && (
                  <CookingWorkbenchModal
                    open={currentPage === 'cooking'}
                    onClose={returnToMain}
                    initialRecipeId={cookingJumpRecipeId}
                    onJumpToNeighbor={(id) => openNeighborPage(id)}
                  />
                )}
              </Suspense>
              <Suspense fallback={currentPage === 'neighbor' ? loadingFallback : null}>
                {currentPage === 'neighbor' && (
                  <NeighborWorkbenchModal
                    open
                    onClose={returnToMain}
                    initialNeighborId={neighborJumpId}
                    onJumpToRecipe={(id) => openCookingPage(id)}
                    onJumpToStarsea={(id) => openStarseaPage({ id })}
                  />
                )}
              </Suspense>
              <Suspense fallback={currentPage === 'creature' ? loadingFallback : null}>
                {currentPage === 'creature' && (
                  <CreatureWorkbenchModal
                    open
                    onClose={returnToMain}
                    initialCreatureId={creatureJumpId}
                    onJumpToStarsea={(id, highlight) => openStarseaPage({ id, highlight })}
                  />
                )}
              </Suspense>
              <Suspense fallback={currentPage === 'starsea' ? loadingFallback : null}>
                {currentPage === 'starsea' && (
                  <StarseaWorkbenchModal
                    open
                    onClose={returnToMain}
                    initialIsletId={starseaJumpTarget?.id}
                    initialHighlightCreatureId={starseaJumpTarget?.highlight}
                    onJumpToCreature={(id) => openCreaturePage(id)}
                    onJumpToFlower={(family, color) =>
                      openFlowerPage({ family, color, openDetail: true })
                    }
                    onJumpToNeighbor={(id) => openNeighborPage(id)}
                  />
                )}
              </Suspense>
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
