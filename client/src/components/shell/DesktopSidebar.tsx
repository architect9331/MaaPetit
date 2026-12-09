import { useState, useCallback, useRef, useEffect, Suspense, lazy, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
  type Modifier,
} from '@dnd-kit/core';
import {
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
  useSortable,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  Plus,
  X,
  Settings,
  Sun,
  Moon,
  Check,
  Copy,
  Edit3,
  XCircle,
  GripVertical,
  ChevronUp,
  ChevronDown,
  ChevronRight,
  ChevronsUp,
  ChevronsDown,
  PanelRightClose,
  Bell,
  History,
  Share2,
  FileText,
  PanelLeftOpen,
  PanelLeftClose,
} from 'lucide-react';
import { resolveThemeMode } from '@/themes';
import { useAppStore } from '@/stores/appStore';
import { useShallow } from 'zustand/react/shallow';
import { getInterfaceLangKey } from '@/i18n';
import { resolveI18nText } from '@/services/contentResolver';
import { ContextMenu, useContextMenu, type MenuItem } from '@/components/ContextMenu';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { GAME_ICONS } from '@/assets/gameIcons';
import { exportFileWithToast, exportWithToast } from '@/utils/tabExportImport';
import { isTauri } from '@/utils/paths';
import { useShell } from './ShellContext';

type CloseConfirmData =
  | { type: 'single'; ids: string[]; name: string }
  | { type: 'multi'; ids: string[] }
  | null;

const LazyUpdatePanel = lazy(async () => {
  const module = await import('@/components/UpdatePanel');
  return { default: module.UpdatePanel };
});

const LazyRecentlyClosedPanel = lazy(async () => {
  const module = await import('@/components/RecentlyClosedPanel');
  return { default: module.RecentlyClosedPanel };
});

const restrictToVerticalAxis: Modifier = ({ transform }) => ({ ...transform, x: 0 });

interface SortableSidebarInstanceRowProps {
  instanceId: string;
  name: string;
  isRunning: boolean;
  isActive: boolean;
  isAnimatingIn: boolean;
  isClosing: boolean;
  isEditing: boolean;
  isCollapsedRail: boolean;
  canReorder: boolean;
  canClose: boolean;
  editName: string;
  onEditNameChange: (val: string) => void;
  onSaveEdit: () => void;
  onCancelEdit: () => void;
  onSelect: () => void;
  onStartEdit: () => void;
  onContextMenu: (e: React.MouseEvent) => void;
  onAnimationEnd: () => void;
  onClose: (e: React.MouseEvent) => void;
  dragHint: string;
  runningLabel: string;
  closeLabel: string;
}

function SortableSidebarInstanceRow({
  instanceId,
  name,
  isRunning,
  isActive,
  isAnimatingIn,
  isClosing,
  isEditing,
  isCollapsedRail,
  canReorder,
  canClose,
  editName,
  onEditNameChange,
  onSaveEdit,
  onCancelEdit,
  onSelect,
  onStartEdit,
  onContextMenu,
  onAnimationEnd,
  onClose,
  dragHint,
  runningLabel,
  closeLabel,
}: SortableSidebarInstanceRowProps) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: instanceId,
    disabled: !canReorder || isEditing || isCollapsedRail,
  });

  const style: CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      onClick={onSelect}
      onDoubleClick={(e) => {
        if (isCollapsedRail) return;
        e.stopPropagation();
        onStartEdit();
      }}
      onContextMenu={onContextMenu}
      onAnimationEnd={onAnimationEnd}
      title={isCollapsedRail ? name : undefined}
      className={clsx(
        'group relative h-[34px] rounded-[8px] flex items-center gap-1.5 cursor-pointer transition-colors',
        isCollapsedRail ? 'justify-center px-0' : 'px-2',
        isActive
          ? 'bg-[var(--mp-selected-bg)] text-accent-hover dark:text-text-primary font-semibold'
          : 'text-text-secondary hover:bg-bg-hover hover:text-text-primary',
        isDragging && 'z-20 opacity-90 bg-bg-elevated shadow-md',
        isAnimatingIn && 'tab-fade-in',
        isClosing && 'tab-fade-out',
      )}
    >
      {isCollapsedRail ? (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onSelect();
          }}
          aria-label={name}
          aria-current={isActive ? 'page' : undefined}
          className="relative inline-flex items-center justify-center w-full h-full rounded-[8px] text-xs font-semibold focus-visible:outline-2 focus-visible:outline-accent"
        >
          {name.slice(0, 1)}
          {isRunning && (
            <span className="absolute top-1 right-1 w-2 h-2 rounded-full bg-accent task-running-indicator" />
          )}
        </button>
      ) : isEditing ? (
        <div
          className="flex-1 flex items-center gap-1 min-w-0"
          onClick={(e) => e.stopPropagation()}
        >
          <input
            type="text"
            value={editName}
            onChange={(e) => onEditNameChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') onSaveEdit();
              else if (e.key === 'Escape') onCancelEdit();
            }}
            onBlur={onSaveEdit}
            autoFocus
            className="flex-1 min-w-0 px-1.5 py-0.5 text-xs rounded-md border border-accent bg-bg-elevated text-text-primary focus:outline-none"
          />
          <button
            type="button"
            onMouseDown={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onSaveEdit();
            }}
            className="p-0.5 rounded hover:bg-success/10 text-success"
          >
            <Check className="w-3 h-3" />
          </button>
          <button
            type="button"
            onMouseDown={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onCancelEdit();
            }}
            className="p-0.5 rounded hover:bg-error/10 text-error"
          >
            <X className="w-3 h-3" />
          </button>
        </div>
      ) : (
        <>
          {canReorder && (
            <button
              type="button"
              {...attributes}
              {...listeners}
              onClick={(e) => e.stopPropagation()}
              className="drag-handle -ml-1 w-3.5 h-5 inline-flex items-center justify-center cursor-grab active:cursor-grabbing opacity-0 group-hover:opacity-60 hover:!opacity-100 focus-visible:opacity-100 shrink-0 rounded"
              title={dragHint}
              aria-label={dragHint}
            >
              <GripVertical className="w-3 h-3" />
            </button>
          )}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onSelect();
            }}
            aria-current={isActive ? 'page' : undefined}
            className="flex-1 min-w-0 h-full flex items-center gap-1.5 text-left rounded-[6px] focus-visible:outline-2 focus-visible:outline-accent"
          >
            {isRunning && (
              <span className="w-2 h-2 rounded-full bg-accent task-running-indicator shrink-0" />
            )}
            <span className="flex-1 min-w-0 truncate text-[14px]">{name}</span>
            {isRunning && (
              <span className="text-xs font-medium text-accent shrink-0 group-hover:hidden">
                {runningLabel}
              </span>
            )}
          </button>
          {!isClosing && canClose && (
            <button
              type="button"
              onClick={onClose}
              className="hidden group-hover:inline-flex p-0.5 rounded text-text-muted hover:bg-error/10 hover:text-error shrink-0"
              title={closeLabel}
              aria-label={closeLabel}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </>
      )}
    </div>
  );
}

export function DesktopSidebar() {
  const { t } = useTranslation();
  const { sidebarExpandedOverlay, setSidebarExpandedOverlay } = useShell();

  const [isNarrowRail, setIsNarrowRail] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(max-width: 959px)').matches : false,
  );
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [closeConfirm, setCloseConfirm] = useState<CloseConfirmData>(null);
  const [showRecentlyClosedPanel, setShowRecentlyClosedPanel] = useState(false);
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [addMenuSub, setAddMenuSub] = useState<'preset' | 'recent' | null>(null);
  const [addMenuPos, setAddMenuPos] = useState<{ top: number; left: number }>({ top: 56, left: 176 });

  const bellButtonRef = useRef<HTMLButtonElement>(null);
  const settingsButtonRef = useRef<HTMLButtonElement>(null);
  const recentlyClosedButtonRef = useRef<HTMLButtonElement>(null);
  const addMenuButtonRef = useRef<HTMLButtonElement>(null);
  const addMenuRef = useRef<HTMLDivElement>(null);

  const dndSensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const {
    instances,
    activeInstanceId,
    createInstance,
    applyPreset,
    reopenRecentlyClosed,
    setActiveInstance,
    renameInstance,
    reorderInstances,
    duplicateInstance,
    theme,
    setTheme,
    setCurrentPage,
    currentPage,
    projectInterface,
    interfaceTranslations,
    language,
    updateInfo,
    recentlyClosed,
    downloadStatus,
    showUpdateDialog,
    setShowUpdateDialog,
    animatingTabIds,
    closingTabIds,
    removeAnimatingTabId,
    startTabCloseAnimation,
    confirmBeforeDelete,
  } = useAppStore(
    useShallow((state) => ({
      instances: state.instances,
      activeInstanceId: state.activeInstanceId,
      createInstance: state.createInstance,
      applyPreset: state.applyPreset,
      reopenRecentlyClosed: state.reopenRecentlyClosed,
      setActiveInstance: state.setActiveInstance,
      renameInstance: state.renameInstance,
      reorderInstances: state.reorderInstances,
      duplicateInstance: state.duplicateInstance,
      theme: state.theme,
      setTheme: state.setTheme,
      setCurrentPage: state.setCurrentPage,
      currentPage: state.currentPage,
      projectInterface: state.projectInterface,
      interfaceTranslations: state.interfaceTranslations,
      language: state.language,
      updateInfo: state.updateInfo,
      recentlyClosed: state.recentlyClosed,
      downloadStatus: state.downloadStatus,
      showUpdateDialog: state.showUpdateDialog,
      setShowUpdateDialog: state.setShowUpdateDialog,
      animatingTabIds: state.animatingTabIds,
      closingTabIds: state.closingTabIds,
      removeAnimatingTabId: state.removeAnimatingTabId,
      startTabCloseAnimation: state.startTabCloseAnimation,
      confirmBeforeDelete: state.confirmBeforeDelete,
    })),
  );

  useEffect(() => {
    if (!addMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (target && (addMenuRef.current?.contains(target) || addMenuButtonRef.current?.contains(target))) {
        return;
      }
      setAddMenuOpen(false);
      setAddMenuSub(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setAddMenuOpen(false);
        setAddMenuSub(null);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [addMenuOpen]);

  const langKey = getInterfaceLangKey(language);
  const langTranslations = interfaceTranslations[langKey];
  const presets = projectInterface?.preset || [];

  const toggleAddMenu = useCallback(
    (anchorEl?: HTMLButtonElement | null) => {
      const el = anchorEl ?? addMenuButtonRef.current;
      if (!addMenuOpen && el) {
        const rect = el.getBoundingClientRect();
        setAddMenuPos({
          top: Math.min(rect.bottom + 4, window.innerHeight - 160),
          left: Math.min(rect.left, window.innerWidth - 220),
        });
      }
      setAddMenuOpen((prev) => !prev);
      setAddMenuSub(null);
    },
    [addMenuOpen],
  );

  const { state: menuState, showAt: showMenuAt, hide: hideMenu } = useContextMenu();

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 959px)');
    const handleChange = () => {
      setIsNarrowRail(mq.matches);
      if (!mq.matches) setSidebarExpandedOverlay(false);
    };
    handleChange();
    mq.addEventListener('change', handleChange);
    return () => mq.removeEventListener('change', handleChange);
  }, [setSidebarExpandedOverlay]);

  useEffect(() => {
    if (recentlyClosed.length === 0) {
      setShowRecentlyClosedPanel(false);
    }
  }, [recentlyClosed.length]);

  useEffect(() => {
    if (!sidebarExpandedOverlay) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSidebarExpandedOverlay(false);
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [sidebarExpandedOverlay, setSidebarExpandedOverlay]);

  const isCollapsedRail = isNarrowRail && !sidebarExpandedOverlay;

  const navigate = (page: Parameters<typeof setCurrentPage>[0]) => {
    setCurrentPage(page);
    if (sidebarExpandedOverlay) setSidebarExpandedOverlay(false);
  };

  const handleNewInstance = () => {
    setCurrentPage('main');
    createInstance(t('instance.defaultName'), false, { blank: true });
  };

  const requestCloseTabs = useCallback(
    (ids: string[], name?: string) => {
      if (confirmBeforeDelete) {
        if (name !== undefined) {
          setCloseConfirm({ type: 'single', ids, name });
        } else {
          setCloseConfirm({ type: 'multi', ids });
        }
      } else {
        ids.forEach((id) => startTabCloseAnimation(id));
      }
    },
    [confirmBeforeDelete, startTabCloseAnimation],
  );

  const handleCloseTab = (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    if (instances.length > 1) {
      const instance = instances.find((inst) => inst.id === id);
      if (instance) {
        requestCloseTabs([id], instance.name);
      }
    }
  };

  const handleSaveEdit = () => {
    if (editingId && editName.trim()) {
      renameInstance(editingId, editName.trim());
    }
    setEditingId(null);
    setEditName('');
  };

  const handleCancelEdit = () => {
    setEditingId(null);
    setEditName('');
  };

  const toggleTheme = () => {
    const currentMode = resolveThemeMode(theme);
    setTheme(currentMode === 'light' ? 'dark' : 'light');
  };

  const handleInstanceContextMenu = useCallback(
    (e: React.MouseEvent, instanceId: string, instanceName: string) => {
      e.preventDefault();
      e.stopPropagation();
      const position = { x: e.clientX, y: e.clientY };
      const instanceIndex = instances.findIndex((i) => i.id === instanceId);
      const isFirst = instanceIndex === 0;
      const isLast = instanceIndex === instances.length - 1;
      const inst = instances.find((i) => i.id === instanceId);
      const projectName = projectInterface?.name;
      const exportHint =
        inst && projectName ? t('preset.exportShareHint', { projectName, tabName: inst.name }) : '';
      const exportFooter = projectName ? t('preset.exportShareFooter', { projectName }) : '';

      const menuItems: MenuItem[] = [
        {
          id: 'new',
          label: t('contextMenu.newTab'),
          icon: Plus,
          onClick: () => {
            setCurrentPage('main');
            createInstance(t('instance.defaultName'), false, { blank: true });
          },
        },
        {
          id: 'duplicate',
          label: t('contextMenu.duplicateTab'),
          icon: Copy,
          onClick: () => duplicateInstance(instanceId),
        },
        {
          id: 'export',
          label: t('contextMenu.exportConfig'),
          icon: Share2,
          disabled: !inst || !projectName,
          children: [
            {
              id: 'export-clipboard',
              label: t('contextMenu.exportToClipboard'),
              icon: Copy,
              onClick: () => {
                if (inst && projectName) {
                  exportWithToast(inst, projectName, exportHint, exportFooter, {
                    success: t('preset.exportSuccess'),
                    failed: t('preset.exportFailed'),
                  });
                }
              },
            },
            {
              id: 'export-file',
              label: t('contextMenu.exportToTxt'),
              icon: FileText,
              onClick: () => {
                if (inst && projectName) {
                  exportFileWithToast(inst, projectName, exportHint, exportFooter, {
                    success: t('preset.exportFileSuccess'),
                    failed: t('preset.exportFileFailed'),
                  });
                }
              },
            },
          ],
        },
        {
          id: 'rename',
          label: t('contextMenu.renameTab'),
          icon: Edit3,
          onClick: () => {
            if (isNarrowRail) setSidebarExpandedOverlay(true);
            setEditingId(instanceId);
            setEditName(instanceName);
          },
        },
        { id: 'divider-1', label: '', divider: true },
        {
          id: 'move-up',
          label: t('contextMenu.moveLeft'),
          icon: ChevronUp,
          disabled: isFirst,
          onClick: () => reorderInstances(instanceIndex, instanceIndex - 1),
        },
        {
          id: 'move-down',
          label: t('contextMenu.moveRight'),
          icon: ChevronDown,
          disabled: isLast,
          onClick: () => reorderInstances(instanceIndex, instanceIndex + 1),
        },
        {
          id: 'move-first',
          label: t('contextMenu.moveToFirst'),
          icon: ChevronsUp,
          disabled: isFirst,
          onClick: () => reorderInstances(instanceIndex, 0),
        },
        {
          id: 'move-last',
          label: t('contextMenu.moveToLast'),
          icon: ChevronsDown,
          disabled: isLast,
          onClick: () => reorderInstances(instanceIndex, instances.length - 1),
        },
        { id: 'divider-2', label: '', divider: true },
        {
          id: 'close',
          label: t('contextMenu.closeTab'),
          icon: X,
          disabled: instances.length <= 1,
          onClick: () => {
            if (inst) requestCloseTabs([instanceId], inst.name);
          },
        },
        {
          id: 'close-others',
          label: t('contextMenu.closeOtherTabs'),
          icon: XCircle,
          disabled: instances.length <= 1,
          onClick: () => {
            const others = instances.map((i) => i.id).filter((id) => id !== instanceId);
            requestCloseTabs(others);
          },
        },
        {
          id: 'close-below',
          label: t('contextMenu.closeTabsToRight'),
          icon: PanelRightClose,
          disabled: instanceIndex >= instances.length - 1,
          onClick: () => {
            const below = instances.slice(instanceIndex + 1).map((i) => i.id);
            requestCloseTabs(below);
          },
        },
      ];

      showMenuAt(position, menuItems);
    },
    [
      instances,
      projectInterface,
      t,
      setCurrentPage,
      createInstance,
      duplicateInstance,
      reorderInstances,
      requestCloseTabs,
      showMenuAt,
      isNarrowRail,
      setSidebarExpandedOverlay,
    ],
  );

  const handleInstanceDragEnd = useCallback(
    (event: DragEndEvent) => {
      const { active, over } = event;
      if (!over || active.id === over.id) return;
      const oldIndex = instances.findIndex((inst) => inst.id === active.id);
      const newIndex = instances.findIndex((inst) => inst.id === over.id);
      if (oldIndex !== -1 && newIndex !== -1 && oldIndex !== newIndex) {
        reorderInstances(oldIndex, newIndex);
      }
    },
    [instances, reorderInstances],
  );

  const hasUpdateBadge = Boolean(
    updateInfo?.hasUpdate || updateInfo?.errorCode || downloadStatus === 'downloading',
  );

  const navItemClass = (active: boolean) =>
    clsx(
      'w-full h-[34px] rounded-[8px] flex items-center gap-2 text-[14px] transition-colors select-none whitespace-nowrap',
      isCollapsedRail ? 'justify-center px-0' : 'px-2',
      active
        ? 'bg-[var(--mp-selected-bg)] text-accent-hover dark:text-text-primary font-semibold'
        : 'text-text-secondary hover:bg-bg-hover hover:text-text-primary font-normal',
    );

  const sidebarNode = (
    <aside
      aria-label="Primary navigation"
      className={clsx(
        'h-full flex flex-col bg-bg-panel border-r border-border shrink-0 select-none',
        sidebarExpandedOverlay
          ? 'fixed top-[var(--mp-titlebar-height,0px)] bottom-0 left-0 z-40 w-[216px] shadow-[var(--mp-shadow-popover)] mxu-overlay-surface'
          : 'w-[var(--mp-sidebar-width)]',
      )}
    >
      <div className={clsx('flex-1 min-h-0 overflow-y-auto flex flex-col gap-4', isCollapsedRail ? 'px-2 py-3' : 'px-3 py-3.5')}>
        {/* Narrow viewport expand/collapse toggle */}
        {isNarrowRail && (
          <div className={clsx('flex items-center', isCollapsedRail ? 'justify-center' : 'justify-end')}>
            <button
              type="button"
              onClick={() => setSidebarExpandedOverlay(!sidebarExpandedOverlay)}
              className="w-7 h-7 rounded-md inline-flex items-center justify-center text-text-secondary hover:bg-bg-hover hover:text-text-primary transition-colors"
              title={
                sidebarExpandedOverlay
                  ? t('redesign.nav.collapseSidebar')
                  : t('redesign.nav.expandSidebar')
              }
              aria-label={
                sidebarExpandedOverlay
                  ? t('redesign.nav.collapseSidebar')
                  : t('redesign.nav.expandSidebar')
              }
            >
              {sidebarExpandedOverlay ? (
                <PanelLeftClose className="w-4 h-4" />
              ) : (
                <PanelLeftOpen className="w-4 h-4" />
              )}
            </button>
          </div>
        )}

        {/* Group 1: Instances (preserves #tab-bar-area onboarding anchor) */}
        <div id="tab-bar-area" className="flex flex-col gap-0.5">
          {!isCollapsedRail ? (
            <div className="flex items-center justify-between px-2 h-[22px] text-xs font-semibold text-text-muted">
              <span>{t('redesign.nav.instances')}</span>
              <div className="flex items-center gap-0.5">
                {recentlyClosed.length > 0 && (
                  <button
                    ref={recentlyClosedButtonRef}
                    type="button"
                    onClick={() => setShowRecentlyClosedPanel((prev) => !prev)}
                    className={clsx(
                      'w-6 h-6 rounded-[6px] inline-flex items-center justify-center transition-colors',
                      showRecentlyClosedPanel
                        ? 'bg-[var(--mp-selected-bg)] text-accent'
                        : 'text-text-secondary hover:bg-bg-hover hover:text-text-primary',
                    )}
                    title={t('recentlyClosed.title')}
                    aria-label={t('recentlyClosed.title')}
                  >
                    <History className="w-3.5 h-3.5" />
                  </button>
                )}
                <button
                  ref={addMenuButtonRef}
                  type="button"
                  data-add-instance-trigger="true"
                  onClick={(e) => toggleAddMenu(e.currentTarget)}
                  aria-expanded={addMenuOpen}
                  className={clsx(
                    'w-6 h-6 rounded-[6px] inline-flex items-center justify-center transition-colors',
                    addMenuOpen
                      ? 'bg-[var(--mp-selected-bg)] text-accent'
                      : 'text-text-secondary hover:bg-bg-hover hover:text-text-primary',
                  )}
                  title={t('titleBar.newTab')}
                  aria-label={t('titleBar.newTab')}
                >
                  <Plus className="w-4 h-4" />
                </button>
              </div>
            </div>
          ) : (
            <button
              ref={addMenuButtonRef}
              type="button"
              data-add-instance-trigger="true"
              onClick={(e) => toggleAddMenu(e.currentTarget)}
              aria-expanded={addMenuOpen}
              className="w-full h-8 rounded-[8px] inline-flex items-center justify-center text-text-secondary hover:bg-bg-hover hover:text-text-primary transition-colors"
              title={t('titleBar.newTab')}
              aria-label={t('titleBar.newTab')}
            >
              <Plus className="w-4 h-4" />
            </button>
          )}

          <DndContext
            sensors={dndSensors}
            collisionDetection={closestCenter}
            modifiers={[restrictToVerticalAxis]}
            onDragEnd={handleInstanceDragEnd}
          >
            <SortableContext
              items={instances.map((i) => i.id)}
              strategy={verticalListSortingStrategy}
            >
              {instances.map((instance) => {
                const isActive = instance.id === activeInstanceId && currentPage === 'main';
                const isAnimatingIn = animatingTabIds.includes(instance.id);
                const isClosing = closingTabIds.includes(instance.id);
                const isEditing = editingId === instance.id && !isCollapsedRail;

                const selectInstance = () => {
                  if (!isClosing) {
                    const alreadyActive =
                      instance.id === activeInstanceId && currentPage === 'main';
                    setActiveInstance(instance.id);
                    if (!alreadyActive) {
                      navigate('main');
                    }
                  }
                };

                return (
                  <SortableSidebarInstanceRow
                    key={instance.id}
                    instanceId={instance.id}
                    name={instance.name}
                    isRunning={instance.isRunning}
                    isActive={isActive}
                    isAnimatingIn={isAnimatingIn}
                    isClosing={isClosing}
                    isEditing={isEditing}
                    isCollapsedRail={isCollapsedRail}
                    canReorder={instances.length > 1}
                    canClose={instances.length > 1}
                    editName={editName}
                    onEditNameChange={setEditName}
                    onSaveEdit={handleSaveEdit}
                    onCancelEdit={handleCancelEdit}
                    onSelect={selectInstance}
                    onStartEdit={() => {
                      setEditingId(instance.id);
                      setEditName(instance.name);
                    }}
                    onContextMenu={(e) => handleInstanceContextMenu(e, instance.id, instance.name)}
                    onAnimationEnd={() => {
                      if (isAnimatingIn) removeAnimatingTabId(instance.id);
                    }}
                    onClose={(e) => handleCloseTab(e, instance.id)}
                    dragHint={t('titleBar.dragToReorder')}
                    runningLabel={t('redesign.nav.running')}
                    closeLabel={t('titleBar.closeTab')}
                  />
                );
              })}
            </SortableContext>
          </DndContext>
        </div>

        {/* Group 2: Planning */}
        <div className="flex flex-col gap-0.5">
          {!isCollapsedRail && (
            <div className="px-2 h-[22px] flex items-center text-xs font-semibold text-text-muted">
              {t('redesign.nav.planning')}
            </div>
          )}
          <button
            type="button"
            onClick={() => navigate('crop')}
            title={t('redesign.nav.crop')}
            aria-current={currentPage === 'crop' ? 'page' : undefined}
            className={navItemClass(currentPage === 'crop')}
          >
            <span className="w-5 h-5 inline-flex items-center justify-center shrink-0">
              <img src={GAME_ICONS.wheat} alt="" aria-hidden="true" className="w-5 h-5 object-contain mp-sprite-shadow" />
            </span>
            {!isCollapsedRail && <span className="flex-1 truncate text-left">{t('redesign.nav.crop')}</span>}
          </button>
          <button
            type="button"
            onClick={() => navigate('flower')}
            title={t('redesign.nav.flower')}
            aria-current={currentPage === 'flower' ? 'page' : undefined}
            className={navItemClass(currentPage === 'flower')}
          >
            <span className="w-5 h-5 inline-flex items-center justify-center shrink-0">
              <img src={GAME_ICONS.flower} alt="" aria-hidden="true" className="w-5 h-5 object-contain mp-sprite-shadow" />
            </span>
            {!isCollapsedRail && <span className="flex-1 truncate text-left">{t('redesign.nav.flower')}</span>}
          </button>
          <button
            type="button"
            onClick={() => navigate('cooking')}
            title={t('redesign.nav.cooking')}
            aria-current={currentPage === 'cooking' ? 'page' : undefined}
            className={navItemClass(currentPage === 'cooking')}
          >
            <span className="w-5 h-5 inline-flex items-center justify-center shrink-0">
              <img src={GAME_ICONS.dish} alt="" aria-hidden="true" className="w-5 h-5 object-contain mp-sprite-shadow" />
            </span>
            {!isCollapsedRail && <span className="flex-1 truncate text-left">{t('redesign.nav.cooking')}</span>}
          </button>
        </div>

        {/* Group 3: Community & Tools */}
        <div className="flex flex-col gap-0.5">
          {!isCollapsedRail && (
            <div className="px-2 h-[22px] flex items-center text-xs font-semibold text-text-muted">
              {t('redesign.nav.community')}
            </div>
          )}
          <button
            type="button"
            onClick={() => navigate('aggregator')}
            title={t('redesign.nav.aggregator')}
            aria-current={currentPage === 'aggregator' ? 'page' : undefined}
            className={navItemClass(currentPage === 'aggregator')}
          >
            <span className="w-5 h-5 inline-flex items-center justify-center shrink-0">
              <img src={GAME_ICONS.starsea} alt="" aria-hidden="true" className="w-5 h-5 object-contain mp-sprite-shadow" />
            </span>
            {!isCollapsedRail && <span className="flex-1 truncate text-left">{t('redesign.nav.aggregator')}</span>}
          </button>
          {isTauri() && (
            <button
              type="button"
              onClick={() => navigate('assist')}
              title={t('redesign.nav.assist')}
              aria-current={currentPage === 'assist' ? 'page' : undefined}
              className={navItemClass(currentPage === 'assist')}
            >
              <span className="w-5 h-5 inline-flex items-center justify-center shrink-0">
                <img src={GAME_ICONS.plan} alt="" aria-hidden="true" className="w-5 h-5 object-contain mp-sprite-shadow" />
              </span>
              {!isCollapsedRail && <span className="flex-1 truncate text-left">{t('redesign.nav.assist')}</span>}
            </button>
          )}
          <button
            type="button"
            onClick={() => navigate('statistics')}
            title={t('redesign.nav.statistics')}
            aria-current={currentPage === 'statistics' ? 'page' : undefined}
            className={navItemClass(currentPage === 'statistics')}
          >
            <span className="w-5 h-5 inline-flex items-center justify-center shrink-0">
              <img src={GAME_ICONS.cards} alt="" aria-hidden="true" className="w-5 h-5 object-contain mp-sprite-shadow" />
            </span>
            {!isCollapsedRail && <span className="flex-1 truncate text-left">{t('redesign.nav.statistics')}</span>}
          </button>
        </div>
      </div>

      {/* Flush 40px footer aligned with bottom log drawer bar */}
      <div
        className={clsx(
          'h-10 shrink-0 border-t border-border flex items-center gap-1',
          isCollapsedRail ? 'justify-center px-1.5' : 'px-3',
        )}
      >
        <button
          ref={settingsButtonRef}
          type="button"
          onClick={() => navigate('settings')}
          title={t('redesign.nav.settings')}
          aria-current={currentPage === 'settings' ? 'page' : undefined}
          className={clsx(
            'h-8 rounded-[8px] flex items-center gap-2 text-[14px] transition-colors',
            isCollapsedRail ? 'w-8 justify-center px-0' : 'flex-1 min-w-0 px-2',
            currentPage === 'settings'
              ? 'bg-[var(--mp-selected-bg)] text-accent-hover dark:text-text-primary font-semibold'
              : 'text-text-secondary hover:bg-bg-hover hover:text-text-primary',
          )}
        >
          <span className="relative w-5 h-5 inline-flex items-center justify-center shrink-0">
            <Settings className="w-4 h-4" />
            {updateInfo?.hasUpdate && (
              <span className="absolute top-0 right-0 w-1.5 h-1.5 rounded-full bg-accent" />
            )}
          </span>
          {!isCollapsedRail && <span className="flex-1 truncate text-left">{t('redesign.nav.settings')}</span>}
        </button>

        {!isCollapsedRail && (
          <>
            {hasUpdateBadge && (
              <button
                ref={bellButtonRef}
                type="button"
                onClick={() => setShowUpdateDialog(!showUpdateDialog)}
                className={clsx(
                  'relative w-7 h-7 rounded-[6px] inline-flex items-center justify-center transition-colors shrink-0',
                  showUpdateDialog ? 'bg-[var(--mp-selected-bg)]' : 'hover:bg-bg-hover',
                )}
                title={
                  updateInfo?.hasUpdate
                    ? t('mirrorChyan.newVersion')
                    : t('mirrorChyan.checkFailed')
                }
                aria-label={t('mirrorChyan.newVersion')}
              >
                <Bell
                  className={clsx(
                    'w-4 h-4',
                    updateInfo?.errorCode ? 'text-warning' : 'text-accent',
                    !showUpdateDialog && 'animate-bell-shake',
                  )}
                />
                {!showUpdateDialog && (
                  <span
                    className={clsx(
                      'absolute top-1 right-1 w-1.5 h-1.5 rounded-full',
                      updateInfo?.hasUpdate ? 'bg-error' : 'bg-warning',
                    )}
                  />
                )}
              </button>
            )}
            <button
              type="button"
              onClick={toggleTheme}
              className="w-7 h-7 rounded-[6px] inline-flex items-center justify-center text-text-secondary hover:bg-bg-hover hover:text-text-primary transition-colors shrink-0"
              title={
                resolveThemeMode(theme) === 'light'
                  ? t('settings.themeDark')
                  : t('settings.themeLight')
              }
              aria-label={
                resolveThemeMode(theme) === 'light'
                  ? t('settings.themeDark')
                  : t('settings.themeLight')
              }
            >
              {resolveThemeMode(theme) === 'light' ? (
                <Moon className="w-4 h-4" />
              ) : (
                <Sun className="w-4 h-4" />
              )}
            </button>
          </>
        )}
      </div>

      {addMenuOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={addMenuRef}
            role="menu"
            aria-label={t('titleBar.newTab')}
            style={{ top: addMenuPos.top, left: addMenuPos.left }}
            className="mxu-overlay-surface fixed z-50 flex items-start gap-1"
          >
            <div className="w-[172px] rounded-[12px] border border-border-strong bg-bg-elevated p-1.5 shadow-[var(--mp-shadow-popover)]">
              <button
                type="button"
                role="menuitem"
                onMouseEnter={() => setAddMenuSub(null)}
                onClick={() => {
                  setAddMenuOpen(false);
                  setAddMenuSub(null);
                  handleNewInstance();
                }}
                className="w-full h-8 px-2.5 rounded-[7px] text-left text-[13px] text-text-primary hover:bg-bg-hover flex items-center justify-between transition-colors"
              >
                <span>新建空白实例</span>
              </button>
              {presets.length > 0 && (
                <button
                  type="button"
                  role="menuitem"
                  onMouseEnter={() => setAddMenuSub('preset')}
                  onClick={() => setAddMenuSub((prev) => (prev === 'preset' ? null : 'preset'))}
                  className={clsx(
                    'w-full h-8 px-2.5 rounded-[7px] text-left text-[13px] flex items-center justify-between transition-colors',
                    addMenuSub === 'preset'
                      ? 'bg-bg-hover text-text-primary font-medium'
                      : 'text-text-primary hover:bg-bg-hover',
                  )}
                >
                  <span>从预设创建</span>
                  <ChevronRight className="w-3.5 h-3.5 text-text-muted shrink-0" />
                </button>
              )}
              <button
                type="button"
                role="menuitem"
                onMouseEnter={() => setAddMenuSub('recent')}
                onClick={() => setAddMenuSub((prev) => (prev === 'recent' ? null : 'recent'))}
                className={clsx(
                  'w-full h-8 px-2.5 rounded-[7px] text-left text-[13px] flex items-center justify-between transition-colors',
                  addMenuSub === 'recent'
                    ? 'bg-bg-hover text-text-primary font-medium'
                    : 'text-text-primary hover:bg-bg-hover',
                )}
              >
                <span>最近关闭</span>
                <ChevronRight className="w-3.5 h-3.5 text-text-muted shrink-0" />
              </button>
            </div>

            {addMenuSub === 'preset' && presets.length > 0 && (
              <div className="w-[216px] rounded-[12px] border border-border-strong bg-bg-elevated p-1.5 shadow-[var(--mp-shadow-popover)] max-h-[260px] overflow-y-auto">
                {presets.map((preset) => {
                  const presetLabel =
                    resolveI18nText(preset.label, langTranslations) || preset.name;
                  const taskCount = preset.task?.length ?? 0;
                  return (
                    <button
                      key={preset.name}
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        const newId = createInstance(presetLabel, false, { blank: true });
                        applyPreset(newId, preset.name);
                        setActiveInstance(newId);
                        navigate('main');
                        setAddMenuOpen(false);
                        setAddMenuSub(null);
                      }}
                      className="w-full h-8 px-2.5 rounded-[7px] text-left text-[13px] text-text-primary hover:bg-bg-hover flex items-center justify-between gap-2 transition-colors"
                    >
                      <span className="truncate">{presetLabel}</span>
                      <span className="text-[11.5px] text-text-muted tabular-nums shrink-0">
                        {taskCount} 任务
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            {addMenuSub === 'recent' && (
              <div className="w-[216px] rounded-[12px] border border-border-strong bg-bg-elevated p-1.5 shadow-[var(--mp-shadow-popover)] max-h-[260px] overflow-y-auto">
                {recentlyClosed.length === 0 ? (
                  <div className="px-2.5 py-2 text-xs text-text-muted">暂无最近关闭的实例</div>
                ) : (
                  recentlyClosed.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        reopenRecentlyClosed(item.id);
                        navigate('main');
                        setAddMenuOpen(false);
                        setAddMenuSub(null);
                      }}
                      className="w-full h-8 px-2.5 rounded-[7px] text-left text-[13px] text-text-primary hover:bg-bg-hover flex items-center justify-between gap-2 transition-colors"
                    >
                      <span className="truncate">{item.name}</span>
                      <span className="text-[11.5px] text-text-muted tabular-nums shrink-0">
                        {item.tasks.length} 任务
                      </span>
                    </button>
                  ))
                )}
              </div>
            )}
          </div>,
          document.body,
        )}

      {menuState.isOpen && (
        <ContextMenu items={menuState.items} position={menuState.position} onClose={hideMenu} />
      )}

      {showUpdateDialog && (
        <Suspense fallback={null}>
          <LazyUpdatePanel
            onClose={() => setShowUpdateDialog(false)}
            anchorRef={bellButtonRef.current ? bellButtonRef : settingsButtonRef}
          />
        </Suspense>
      )}

      {showRecentlyClosedPanel && (
        <Suspense fallback={null}>
          <LazyRecentlyClosedPanel
            onClose={() => setShowRecentlyClosedPanel(false)}
            anchorRef={recentlyClosedButtonRef}
          />
        </Suspense>
      )}

      <ConfirmDialog
        open={closeConfirm !== null}
        title={
          closeConfirm?.type === 'multi'
            ? t('titleBar.closeMultiTabConfirmTitle')
            : t('titleBar.closeTabConfirmTitle')
        }
        message={
          closeConfirm?.type === 'single'
            ? t('titleBar.closeTabConfirmMessage', { name: closeConfirm.name })
            : t('titleBar.closeMultiTabConfirmMessage', { count: closeConfirm?.ids.length || 0 })
        }
        confirmText={t('common.close')}
        cancelText={t('common.cancel')}
        destructive
        onConfirm={() => {
          if (closeConfirm) {
            closeConfirm.ids.forEach((id) => startTabCloseAnimation(id));
            setCloseConfirm(null);
          }
        }}
        onCancel={() => setCloseConfirm(null)}
      />
    </aside>
  );

  if (sidebarExpandedOverlay) {
    return (
      <>
        <div className="w-[var(--mp-sidebar-width)] shrink-0" aria-hidden="true" />
        <div
          className="fixed inset-x-0 bottom-0 top-[var(--mp-titlebar-height,0px)] z-30 bg-black/25"
          onClick={() => setSidebarExpandedOverlay(false)}
        />
        {sidebarNode}
      </>
    );
  }

  return sidebarNode;
}
