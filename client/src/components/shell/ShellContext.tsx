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
import type { CropWorkbenchTab } from '@/components/CropWorkbenchModal';
import type { FlowerColorId, FlowerFamilyId } from '@/utils/flowerHybrid';

export interface FlowerJumpTarget {
  family: FlowerFamilyId;
  color: FlowerColorId;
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

  /** Narrow desktop (850-959px) temporary expanded sidebar overlay. */
  sidebarExpandedOverlay: boolean;
  setSidebarExpandedOverlay: (open: boolean) => void;

  /** Add-task panel open state shared between Toolbar host and main workspace. */
  showAddTaskPanel: boolean;
  setShowAddTaskPanel: (open: boolean) => void;
  toggleAddTaskPanel: () => void;

  /** Cross-workbench navigation parameters (Crop <-> Flower). */
  cropInitialTab: CropWorkbenchTab;
  openCropPage: (tab?: CropWorkbenchTab) => void;
  flowerJumpTarget: FlowerJumpTarget | null;
  openFlowerPage: (target?: FlowerJumpTarget | null) => void;
  clearFlowerJumpTarget: () => void;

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
  const [cropInitialTab, setCropInitialTab] = useState<CropWorkbenchTab>('radiant');
  const [flowerJumpTarget, setFlowerJumpTarget] = useState<FlowerJumpTarget | null>(null);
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

  const openCropPage = useCallback(
    (tab: CropWorkbenchTab = 'radiant') => {
      setCropInitialTab(tab);
      setCurrentPage('crop');
    },
    [setCurrentPage],
  );

  const openFlowerPage = useCallback(
    (target: FlowerJumpTarget | null = null) => {
      setFlowerJumpTarget(target);
      setCurrentPage('flower');
    },
    [setCurrentPage],
  );

  const clearFlowerJumpTarget = useCallback(() => setFlowerJumpTarget(null), []);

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
