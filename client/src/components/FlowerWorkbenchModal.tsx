import { useTabEntry } from '@/components/ui/useTabEntry';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { BookOpen, Flower2, Grid3X3, X } from 'lucide-react';
import { PageFrame, PageHeader, PageHeaderTabs } from '@/components/ui/PageFrame';
import { useFlowerDye } from '@/features/flower-dye';
import { KNOWN_FLOWER_KEYS, syncParentDraft, type FlowerInventory } from '@/utils/flowerBoard';
import {
  buildBreedingTree, flowerKey, type FlowerColorId, type FlowerFamilyId, type FlowerRecipe,
} from '@/utils/flowerHybrid';
import { getFlowerDisplayName } from '@/utils/flowerLabels';
import { useFlowerOptimization } from './FlowerOptimization';
import { useFlowerScan } from './FlowerPlacementPanel';
import { FlowerCatalog, totalCatalogColors, useCatalogFilters } from './flowerWorkbench/FlowerCatalog';
import { BreedingTreeView } from './flowerWorkbench/RecipeItems';
import type { StockControls } from './flowerWorkbench/SimulatorControls';
import { SimulatorPanel } from './flowerWorkbench/SimulatorPanel';
import { previewParentCounts, useFlowerInventory } from './flowerWorkbench/useFlowerInventory';
import { loadInitialFlowerPlan, useFlowerPlan } from './flowerWorkbench/useFlowerPlan';
import { useGardenView } from './flowerWorkbench/useGardenView';
import { AlbumControls } from '@/components/items/AlbumControls';
import { FlowerHandbookDetail } from '@/components/flowerWorkbench/FlowerHandbookDetail';
import {
  HandbookBack, HandbookProgressPill, HandbookSection, WorkbenchNavigationBack, handbookSelected,
} from '@/components/items/HandbookUI';
import { DialogFrame } from './ui/DialogFrame';
import { useModalFocusTrap } from './ui/Modal';
import { WorkbenchModalShell } from './ui/WorkbenchModalShell';

type WorkbenchTab = 'recipes' | 'simulator' | 'dye';
type FlowerTarget = { family: FlowerFamilyId; color: FlowerColorId };

interface FlowerWorkbenchModalProps {
  open: boolean;
  onClose: () => void;
  navigationBack?: () => void;
  variant?: 'modal' | 'page';
  backBanner?: ReactNode;
  initialTarget?: (FlowerTarget & { openDetail?: boolean }) | null;
  jumpSeq?: number;
  onJumpToNeighbor?: (id: string) => void;
  onJumpToStarsea?: (id: string) => void;
  /** Opens the aggregator's shop channel with this search (a 格连商店 seed). */
  onSearchAggregator?: (query: string) => void;
}

export function FlowerWorkbenchModal({
  open,
  onClose,
  navigationBack,
  variant = 'modal',
  backBanner,
  initialTarget = null,
  jumpSeq,
  onJumpToNeighbor,
  onJumpToStarsea,
  onSearchAggregator,
}: FlowerWorkbenchModalProps) {
  const { t } = useTranslation();
  const isPage = variant === 'page';
  const [initial] = useState(loadInitialFlowerPlan);
  const [tab, setTab] = useState<WorkbenchTab>(initial.showSimulator ? 'simulator' : 'recipes');
  const filters = useCatalogFilters();
  const body = useTabEntry(isPage ? tab : undefined);
  const dialog = useRef<HTMLDivElement>(null);
  // Details can belong to a different family than the current recipe search.
  const [detail, setDetail] = useState<FlowerTarget | null>(initialTarget?.openDetail ? initialTarget : null);
  const openTab = useCallback((next: WorkbenchTab) => {
    setDetail(null);
    setTab(next);
  }, []);
  const dye = useFlowerDye({
    active: open && tab === 'dye',
    onOpen: () => openTab('dye'),
    onDetail: (family, color) => setDetail({ family, color }),
  });
  const lastAppliedJumpSeqRef = useRef<number>(0);
  const initializedModalRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    if (isPage && jumpSeq !== undefined) {
      if (jumpSeq === 0 || jumpSeq === lastAppliedJumpSeqRef.current) return;
      lastAppliedJumpSeqRef.current = jumpSeq;
    } else if (!isPage) {
      if (initializedModalRef.current) return;
      initializedModalRef.current = true;
    }
    if (initialTarget && KNOWN_FLOWER_KEYS.has(flowerKey(initialTarget.family, initialTarget.color))) {
      filters.resetForTarget(initialTarget.family, initialTarget.color);
      openTab('recipes');
      if (initialTarget.openDetail) setDetail(initialTarget);
    } else if (!isPage) {
      setDetail(null);
    }
  }, [open, isPage, jumpSeq, initialTarget]);

  useModalFocusTrap({
    active: open && !isPage,
    containerRef: dialog,
    onEscape: detail ? () => setDetail(null) : navigationBack ?? onClose,
  });

  const {
    owned, toggleOwned, markOwned, collectOwned, resetOwned, setFamilyOwnedAll,
    inventory, ledger, available, commitInventory, clearInventory, setStock,
    saveFailed, inventorySaveFailed, ledgerFailed,
  } = useFlowerInventory(open);
  const planModel = useFlowerPlan(initial, open, tab === 'simulator', available);
  const {
    parentColors, updatePlan, reSolve, inputs, solveParams, chooseRecipe, planSaveFailed,
    maxCountSaveFailed, plan, setPlan, activeRecipe, targetColors,
  } = planModel;
  const { simFamily, colorCounts, spaceMode, manualCells } = plan;

  const syncPlanStock = useCallback((nextAvailable: FlowerInventory, keepLayout = false) => {
    const { affectsPlan, remaining } = syncParentDraft(simFamily, parentColors, colorCounts, available, nextAvailable);
    if (affectsPlan) (keepLayout ? updatePlan : reSolve)({ quantityMode: 'fixed_pair', colorCounts: remaining });
    else if (remaining !== colorCounts) updatePlan({ colorCounts: remaining });
  }, [simFamily, parentColors, colorCounts, available, updatePlan, reSolve]);
  useFlowerScan(open, inventory, (next, seen) => {
    syncPlanStock(commitInventory(next), true);
    collectOwned(seen);
  });

  const { resetForTarget } = filters;
  const stockControls = useMemo<StockControls>(() => {
    const { pending, exceedsStockLimit } = previewParentCounts(inventory, ledger, simFamily, inputs.editedCounts);
    return {
      inventory, available, ledger, ledgerFailed, pending, exceedsStockLimit,
      saveParentCounts: () => {
        if (!pending) return;
        // 写回试算时保留台账和当前布局，只清除数量草稿。
        commitInventory(pending, ledger);
        updatePlan({ colorCounts: {} });
      },
      editStock: (notes, stock) => syncPlanStock(commitInventory(stock, notes)),
      editInventory: () => {
        resetForTarget(simFamily);
        openTab('recipes');
      },
    };
  }, [
    inventory, available, ledger, ledgerFailed, simFamily, inputs.editedCounts,
    commitInventory, updatePlan, syncPlanStock, resetForTarget, openTab,
  ]);

  const solver = useFlowerOptimization(solveParams, spaceMode === 'custom' && manualCells !== null, open);
  const garden = useGardenView({
    open, plan, setPlan, activeRecipe, targetColors,
    solvedLayout: solver.layout, displayedParams: solver.params, computing: solver.computing,
  });
  const handleSimulateRecipe = (recipe: FlowerRecipe) => {
    chooseRecipe(recipe, true);
    openTab('simulator');
  };

  if (!open) return null;

  const detailContent = detail && (
    <>
      <FlowerHandbookDetail
        family={detail.family} color={detail.color}
        renderHairDye={dye.renderHairDye}
        owned={owned.has(flowerKey(detail.family, detail.color))}
        onToggle={() => toggleOwned(detail.family, detail.color)}
        onFlower={color => setDetail({ family: detail.family, color })}
        onSimulate={handleSimulateRecipe}
        onNeighbor={onJumpToNeighbor} onStarsea={onJumpToStarsea}
      />
      <HandbookSection title={t('flowerWorkbench.breedingTreeTitle')}>
        <BreedingTreeView node={buildBreedingTree(detail.family, detail.color)}
          owned={owned} onSimulateRecipe={handleSimulateRecipe} />
      </HandbookSection>
    </>
  );

  const flowerTabs = [
    {
      id: 'recipes',
      label: t('flowerWorkbench.tabRecipes'),
      badge: `${owned.size}/${totalCatalogColors}`,
      icon: BookOpen,
    },
    { id: 'simulator', label: t('flowerWorkbench.tabSimulator'), icon: Grid3X3 },
    dye.tab,
  ] as const;

  const workbenchContent = (
    <>
      {isPage ? (
        <PageHeader
          title={t('redesign.nav.flower')}
          backBanner={backBanner}
          navigation={
            <PageHeaderTabs
              overflowLabel={t('common.more')}
              ariaLabel={t('flowerWorkbench.title')}
              activeId={tab}
              items={flowerTabs.map((item) => ({
                id: item.id,
                content: item.label,
              }))}
              layoutKey={flowerTabs.map((item) => item.label).join('|')}
              onSelect={openTab}
            />
          }
          context={
            <HandbookProgressPill
              label={t('handbook.flowerColorPill', '花色收集')}
              current={owned.size}
              total={totalCatalogColors}
            />
          }
          actions={<AlbumControls />}
        />
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-border bg-bg-secondary px-6 py-4">
          <div className="flex items-center gap-3.5 min-w-0">
            {navigationBack && <WorkbenchNavigationBack onBack={navigationBack} />}
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-accent/15 text-accent shrink-0 border border-accent/25">
              <Flower2 className="h-6 w-6" />
            </div>
            <div className="min-w-0">
              <h2 className="text-lg font-bold tracking-tight text-text-primary">
                {t('flowerWorkbench.title')}
              </h2>
              <p className="mt-0.5 text-xs text-text-secondary truncate">
                {t('flowerWorkbench.subtitle')}
              </p>
            </div>
          </div>

          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex flex-wrap items-center gap-1 rounded-xl border border-border/80 bg-bg-tertiary/70 p-1">
              {flowerTabs.map((item) => {
                const Icon = item.icon;
                const active = tab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => openTab(item.id)}
                    className={clsx(
                      'inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold transition-all',
                      active
                        ? handbookSelected
                        : 'text-text-secondary hover:bg-bg-hover hover:text-text-primary',
                    )}
                  >
                    <Icon className="h-4 w-4" />
                    <span>{item.label}</span>
                    {'badge' in item && (
                      <span
                        className={clsx(
                          'rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums',
                          active
                            ? 'bg-[var(--mp-selected-bg)] text-text-primary'
                            : 'bg-bg-primary text-text-secondary',
                        )}
                      >
                        {item.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-transparent p-2 text-text-secondary hover:border-border hover:bg-bg-hover hover:text-text-primary transition-colors"
              aria-label={t('flowerWorkbench.closeAria')}
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>
      )}
      {(saveFailed || inventorySaveFailed || maxCountSaveFailed || planSaveFailed || solver.saveFailed) && (
        <p role="alert" className="shrink-0 border-b border-warning/30 bg-warning/10 px-6 py-2 text-sm text-text-primary">
          {inventorySaveFailed || planSaveFailed || maxCountSaveFailed || solver.saveFailed
            ? t('flowerWorkbench.planSaveFailed') : t('common.workbenchSaveFailed')}
        </p>
      )}

      {/* 主体滚动区 */}
      <div ref={body} key={tab} className={clsx(isPage ? 'grow shrink-0' : 'flex-1 min-h-0 overflow-y-auto', 'px-[var(--mp-page-gutter,24px)] py-5 space-y-5')}>
        {tab === 'dye' && <div hidden={!isPage && !!detail}>{dye.panel}</div>}
        {!isPage && detail ? (
          <div key={flowerKey(detail.family, detail.color)} className="space-y-4">
            <HandbookBack onBack={() => setDetail(null)} />
            {detailContent}
          </div>
        ) : (
          <>
            {tab === 'recipes' && (
              <FlowerCatalog
                filters={filters} owned={owned} markOwned={markOwned} resetOwned={resetOwned}
                toggleOwned={toggleOwned} setFamilyOwnedAll={setFamilyOwnedAll}
                inventory={inventory} available={available}
                setStock={(family, color, count) => syncPlanStock(setStock(family, color, count))}
                clearInventory={() => syncPlanStock(clearInventory())}
                onSearchAggregator={onSearchAggregator} onDetail={setDetail} onSimulate={handleSimulateRecipe}
              />
            )}

            {tab === 'simulator' && (
              <SimulatorPanel model={planModel} solver={solver} stock={stockControls} garden={garden} />
            )}
          </>
        )}
      </div>
      {isPage && detail && (
        <DialogFrame
          open
          onClose={() => setDetail(null)}
          title={getFlowerDisplayName(detail.family, detail.color)}
          width={780}
          closeLabel={t('common.close')}
          bodyClassName="space-y-4"
        >
          {detailContent}
        </DialogFrame>
      )}
    </>
  );

  if (isPage) {
    return (
      <PageFrame scrollKey={tab}>
        {workbenchContent}
      </PageFrame>
    );
  }

  return (
    <WorkbenchModalShell
      title={t('flowerWorkbench.title')}
      onClose={onClose}
      dialogRef={dialog}
    >
      {workbenchContent}
    </WorkbenchModalShell>
  );
}
