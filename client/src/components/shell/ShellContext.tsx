import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { useAppStore } from '@/stores/appStore';
import type { PageView } from '@/stores/types';
import type { CropWorkbenchTab } from '@/components/CropWorkbenchModal';
import type { FlowerColorId, FlowerFamilyId } from '@/utils/flowerHybrid';

export interface FlowerJumpTarget {
  family: FlowerFamilyId;
  color: FlowerColorId;
  openDetail?: boolean;
}

export interface StarseaJumpTarget {
  id?: string;
  highlight?: string;
}

export interface WorkbenchBackEntry {
  fromPage: PageView;
  label: string;
  restore?: () => void;
}

export interface ShellContextValue {
  /** Per-instance transient focused task id for the desktop right detail pane. */
  selectedTaskByInstance: Record<string, string | null>;
  getSelectedTaskId: (instanceId: string | undefined) => string | null;
  setSelectedTaskId: (instanceId: string, taskId: string | null) => void;

  /** Collapsible bottom logs drawer on the desktop main workspace. */
  logsOpen: boolean;
  setLogsOpen: (open: boolean) => void;
  toggleLogs: () => void;

  /** Desktop connection popover visibility (lifecycle stays mounted persistently). */
  connectPopoverOpen: boolean;
  setConnectPopoverOpen: (open: boolean) => void;
  toggleConnectPopover: (anchor?: HTMLElement | null) => void;
  connectAnchorRef: RefObject<HTMLButtonElement | null>;
  activeConnectAnchorEl: HTMLElement | null;

  /** Narrow desktop temporary expanded sidebar overlay. */
  sidebarExpandedOverlay: boolean;
  setSidebarExpandedOverlay: (open: boolean) => void;

  /** Add-task panel open state shared between Toolbar host and main workspace. */
  showAddTaskPanel: boolean;
  setShowAddTaskPanel: (open: boolean) => void;
  toggleAddTaskPanel: () => void;

  /** Cross-workbench navigation parameters across all 6 planning & handbook workbenches. */
  cropInitialTab: CropWorkbenchTab;
  openCropPage: (tab?: CropWorkbenchTab, fromEntry?: WorkbenchBackEntry | null) => void;

  flowerJumpTarget: FlowerJumpTarget | null;
  openFlowerPage: (target?: FlowerJumpTarget | null, fromEntry?: WorkbenchBackEntry | null) => void;
  clearFlowerJumpTarget: () => void;

  cookingJumpRecipeId: string | null;
  openCookingPage: (recipeId?: string | null, fromEntry?: WorkbenchBackEntry | null) => void;
  clearCookingJumpRecipeId: () => void;

  neighborJumpId: string | null;
  openNeighborPage: (neighborId?: string | null, fromEntry?: WorkbenchBackEntry | null) => void;
  clearNeighborJumpId: () => void;

  creatureJumpId: string | null;
  openCreaturePage: (creatureId?: string | null, fromEntry?: WorkbenchBackEntry | null) => void;
  clearCreatureJumpId: () => void;

  starseaJumpTarget: StarseaJumpTarget | null;
  openStarseaPage: (target?: StarseaJumpTarget | null, fromEntry?: WorkbenchBackEntry | null) => void;
  clearStarseaJumpTarget: () => void;

  /** Cross-module back stack (sidebar root clicks clear it; cross-jumps push onto it). */
  backStack: WorkbenchBackEntry[];
  pushBackEntry: (entry: WorkbenchBackEntry) => void;
  popBackEntry: () => void;
  clearBackStack: () => void;
  navigateRootPage: (page: PageView) => void;

  /** Persistent portal slots for unique Toolbar & ConnectionPanel hosts. */
  toolbarSlotEl: HTMLDivElement | null;
  setToolbarSlotEl: (el: HTMLDivElement | null) => void;
  connectionSlotEl: HTMLDivElement | null;
  setConnectionSlotEl: (el: HTMLDivElement | null) => void;
}

const ShellContext = createContext<ShellContextValue | null>(null);

export interface ShellProviderProps {
  showAddTaskPanel: boolean;
  setShowAddTaskPanel: (open: boolean) => void;
  children: ReactNode;
}

export function ShellProvider({
  showAddTaskPanel,
  setShowAddTaskPanel,
  children,
}: ShellProviderProps) {
  const setCurrentPage = useAppStore((s) => s.setCurrentPage);

  const [selectedTaskByInstance, setSelectedTaskByInstance] = useState<
    Record<string, string | null>
  >({});
  const [logsOpen, setLogsOpen] = useState(false);
  const [connectPopoverOpen, setConnectPopoverOpen] = useState(false);
  const [activeConnectAnchorEl, setActiveConnectAnchorEl] = useState<HTMLElement | null>(null);
  const [sidebarExpandedOverlay, setSidebarExpandedOverlay] = useState(false);

  const [cropInitialTab, setCropInitialTab] = useState<CropWorkbenchTab>('handbook');
  const [flowerJumpTarget, setFlowerJumpTarget] = useState<FlowerJumpTarget | null>(null);
  const [cookingJumpRecipeId, setCookingJumpRecipeId] = useState<string | null>(null);
  const [neighborJumpId, setNeighborJumpId] = useState<string | null>(null);
  const [creatureJumpId, setCreatureJumpId] = useState<string | null>(null);
  const [starseaJumpTarget, setStarseaJumpTarget] = useState<StarseaJumpTarget | null>(null);
  const [backStack, setBackStack] = useState<WorkbenchBackEntry[]>([]);

  const [toolbarSlotEl, setToolbarSlotEl] = useState<HTMLDivElement | null>(null);
  const [connectionSlotEl, setConnectionSlotEl] = useState<HTMLDivElement | null>(null);
  const connectAnchorRef = useRef<HTMLButtonElement | null>(null);

  const getSelectedTaskId = useCallback(
    (instanceId: string | undefined) => {
      if (!instanceId) return null;
      return selectedTaskByInstance[instanceId] ?? null;
    },
    [selectedTaskByInstance],
  );

  const setSelectedTaskId = useCallback((instanceId: string, taskId: string | null) => {
    setSelectedTaskByInstance((prev) =>
      prev[instanceId] === taskId ? prev : { ...prev, [instanceId]: taskId },
    );
  }, []);

  const toggleLogs = useCallback(() => setLogsOpen((prev) => !prev), []);
  const toggleConnectPopover = useCallback((anchor?: HTMLElement | null) => {
    setConnectPopoverOpen((prev) => {
      const next = !prev;
      if (next && anchor) {
        setActiveConnectAnchorEl(anchor);
      } else if (next) {
        setActiveConnectAnchorEl(null);
      }
      return next;
    });
  }, []);
  const toggleAddTaskPanel = useCallback(
    () => setShowAddTaskPanel(!showAddTaskPanel),
    [showAddTaskPanel, setShowAddTaskPanel],
  );

  const pushBackEntry = useCallback((entry: WorkbenchBackEntry) => {
    setBackStack((prev) => [...prev.slice(-11), entry]);
  }, []);

  const clearBackStack = useCallback(() => setBackStack([]), []);

  const popBackEntry = useCallback(() => {
    setBackStack((prev) => {
      if (prev.length === 0) return prev;
      const top = prev[prev.length - 1];
      const next = prev.slice(0, -1);
      if (top.restore) {
        top.restore();
      } else {
        setCurrentPage(top.fromPage);
      }
      return next;
    });
  }, [setCurrentPage]);

  const navigateRootPage = useCallback(
    (page: PageView) => {
      setBackStack([]);
      setFlowerJumpTarget(null);
      setCookingJumpRecipeId(null);
      setNeighborJumpId(null);
      setCreatureJumpId(null);
      setStarseaJumpTarget(null);
      setCurrentPage(page);
    },
    [setCurrentPage],
  );

  const openCropPage = useCallback(
    (tab: CropWorkbenchTab = 'handbook', fromEntry: WorkbenchBackEntry | null = null) => {
      if (fromEntry) pushBackEntry(fromEntry);
      setCropInitialTab(tab);
      setCurrentPage('crop');
    },
    [pushBackEntry, setCurrentPage],
  );

  const openFlowerPage = useCallback(
    (target: FlowerJumpTarget | null = null, fromEntry: WorkbenchBackEntry | null = null) => {
      if (fromEntry) pushBackEntry(fromEntry);
      setFlowerJumpTarget(target ? { ...target } : null);
      setCurrentPage('flower');
    },
    [pushBackEntry, setCurrentPage],
  );

  const openCookingPage = useCallback(
    (recipeId: string | null = null, fromEntry: WorkbenchBackEntry | null = null) => {
      if (fromEntry) pushBackEntry(fromEntry);
      setCookingJumpRecipeId(recipeId);
      setCurrentPage('cooking');
    },
    [pushBackEntry, setCurrentPage],
  );

  const openNeighborPage = useCallback(
    (neighborId: string | null = null, fromEntry: WorkbenchBackEntry | null = null) => {
      if (fromEntry) pushBackEntry(fromEntry);
      setNeighborJumpId(neighborId);
      setCurrentPage('neighbor');
    },
    [pushBackEntry, setCurrentPage],
  );

  const openCreaturePage = useCallback(
    (creatureId: string | null = null, fromEntry: WorkbenchBackEntry | null = null) => {
      if (fromEntry) pushBackEntry(fromEntry);
      setCreatureJumpId(creatureId);
      setCurrentPage('creature');
    },
    [pushBackEntry, setCurrentPage],
  );

  const openStarseaPage = useCallback(
    (target: StarseaJumpTarget | null = null, fromEntry: WorkbenchBackEntry | null = null) => {
      if (fromEntry) pushBackEntry(fromEntry);
      setStarseaJumpTarget(target ? { ...target } : null);
      setCurrentPage('starsea');
    },
    [pushBackEntry, setCurrentPage],
  );

  const clearFlowerJumpTarget = useCallback(() => setFlowerJumpTarget(null), []);
  const clearCookingJumpRecipeId = useCallback(() => setCookingJumpRecipeId(null), []);
  const clearNeighborJumpId = useCallback(() => setNeighborJumpId(null), []);
  const clearCreatureJumpId = useCallback(() => setCreatureJumpId(null), []);
  const clearStarseaJumpTarget = useCallback(() => setStarseaJumpTarget(null), []);

  const value = useMemo<ShellContextValue>(
    () => ({
      selectedTaskByInstance,
      getSelectedTaskId,
      setSelectedTaskId,
      logsOpen,
      setLogsOpen,
      toggleLogs,
      connectPopoverOpen,
      setConnectPopoverOpen,
      toggleConnectPopover,
      connectAnchorRef,
      activeConnectAnchorEl,
      sidebarExpandedOverlay,
      setSidebarExpandedOverlay,
      showAddTaskPanel,
      setShowAddTaskPanel,
      toggleAddTaskPanel,
      cropInitialTab,
      openCropPage,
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
      backStack,
      pushBackEntry,
      popBackEntry,
      clearBackStack,
      navigateRootPage,
      toolbarSlotEl,
      setToolbarSlotEl,
      connectionSlotEl,
      setConnectionSlotEl,
    }),
    [
      selectedTaskByInstance,
      getSelectedTaskId,
      setSelectedTaskId,
      logsOpen,
      toggleLogs,
      connectPopoverOpen,
      toggleConnectPopover,
      activeConnectAnchorEl,
      sidebarExpandedOverlay,
      showAddTaskPanel,
      setShowAddTaskPanel,
      toggleAddTaskPanel,
      cropInitialTab,
      openCropPage,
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
      backStack,
      pushBackEntry,
      popBackEntry,
      clearBackStack,
      navigateRootPage,
      toolbarSlotEl,
      connectionSlotEl,
    ],
  );

  return <ShellContext.Provider value={value}>{children}</ShellContext.Provider>;
}

export function useShell(): ShellContextValue {
  const ctx = useContext(ShellContext);
  if (!ctx) {
    throw new Error('useShell must be used inside ShellProvider');
  }
  return ctx;
}

export function useOptionalShell(): ShellContextValue | null {
  return useContext(ShellContext);
}
