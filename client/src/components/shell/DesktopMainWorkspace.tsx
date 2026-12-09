import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { ChevronDown, ChevronUp, Plus, Check, Minus } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useAppStore } from '@/stores/appStore';
import {
  isBackgroundModeEnabled,
  isTaskBackgroundAllowed,
  isTaskCompatible,
} from '@/stores/helpers';
import { TaskList, AddTaskPanel, LogsPanel } from '@/components';
import { EmptyInstanceGuide } from '@/components/TaskList';
import { TaskDetailPanel } from '@/components/TaskItem';
import { isTaskAvailable } from '@/utils/developerTasks';
import { useShell } from './ShellContext';

function formatElapsed(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/** Persist per-instance run start timestamps globally across route switches and unmounted periods. */
const instanceRunStartedAt = new Map<string, number>();

function syncInstanceRunTimestamps(instances: Array<{ id: string; isRunning: boolean }>) {
  const runningIds = new Set<string>();
  for (const inst of instances) {
    if (inst.isRunning) {
      runningIds.add(inst.id);
      if (!instanceRunStartedAt.has(inst.id)) {
        instanceRunStartedAt.set(inst.id, Date.now());
      }
    } else {
      instanceRunStartedAt.delete(inst.id);
    }
  }
  for (const id of Array.from(instanceRunStartedAt.keys())) {
    if (!runningIds.has(id)) {
      instanceRunStartedAt.delete(id);
    }
  }
}

syncInstanceRunTimestamps(useAppStore.getState().instances);
useAppStore.subscribe((state) => state.instances, syncInstanceRunTimestamps);

export function DesktopMainWorkspace() {
  const { t } = useTranslation();
  const {
    showAddTaskPanel,
    setShowAddTaskPanel,
    toggleAddTaskPanel,
    setToolbarSlotEl,
    getSelectedTaskId,
    setSelectedTaskId,
    logsOpen,
    setLogsOpen,
    toggleLogs,
    connectPopoverOpen,
    toggleConnectPopover,
  } = useShell();

  const {
    activeInstanceId,
    instances,
    instanceConnectionStatus,
    instanceTaskRunStatus,
    projectInterface,
    selectedController,
    selectedResource,
    globalOptionValues,
    selectAllTasks,
    devMode,
  } = useAppStore(
    useShallow((state) => ({
      activeInstanceId: state.activeInstanceId,
      instances: state.instances,
      instanceConnectionStatus: state.instanceConnectionStatus,
      instanceTaskRunStatus: state.instanceTaskRunStatus,
      projectInterface: state.projectInterface,
      selectedController: state.selectedController,
      selectedResource: state.selectedResource,
      globalOptionValues: state.globalOptionValues,
      selectAllTasks: state.selectAllTasks,
      devMode: state.devMode,
    })),
  );

  const activeInstance = useMemo(
    () => instances.find((i) => i.id === activeInstanceId) ?? instances[0] ?? null,
    [instances, activeInstanceId],
  );

  const tasks = useMemo(
    () =>
      (activeInstance?.selectedTasks ?? []).filter((task) =>
        isTaskAvailable(
          projectInterface?.task.find((def) => def.name === task.taskName),
          devMode,
        ),
      ),
    [activeInstance?.selectedTasks, projectInterface, devMode],
  );
  const storedSelectedId = getSelectedTaskId(activeInstance?.id);

  // Resolve and validate desktop focus per instance; fall back to running task or first task
  const resolvedSelectedTask = useMemo(() => {
    if (!activeInstance || tasks.length === 0) return null;
    if (storedSelectedId) {
      const exact = tasks.find((task) => task.id === storedSelectedId);
      if (exact) return exact;
    }
    const statusMap = instanceTaskRunStatus[activeInstance.id];
    if (statusMap) {
      const running = tasks.find((task) => statusMap[task.id] === 'running');
      if (running) return running;
    }
    return tasks[0] ?? null;
  }, [activeInstance, tasks, storedSelectedId, instanceTaskRunStatus]);

  useEffect(() => {
    if (!activeInstance) return;
    const targetId = resolvedSelectedTask?.id ?? null;
    if (storedSelectedId !== targetId) {
      setSelectedTaskId(activeInstance.id, targetId);
    }
  }, [activeInstance, resolvedSelectedTask, storedSelectedId, setSelectedTaskId]);

  const isRunning = Boolean(activeInstance?.isRunning);
  const prevRunningRef = useRef(isRunning);
  const activeId = activeInstance?.id;
  const [runElapsedSec, setRunElapsedSec] = useState(() => {
    if (!activeId || !isRunning) return 0;
    const started = instanceRunStartedAt.get(activeId);
    return started ? Math.max(0, Math.floor((Date.now() - started) / 1000)) : 0;
  });

  // Sync per-instance start timestamps whenever any instance starts or stops
  useEffect(() => {
    const runningIds = new Set<string>();
    for (const inst of instances) {
      if (inst.isRunning) {
        runningIds.add(inst.id);
        if (!instanceRunStartedAt.has(inst.id)) {
          instanceRunStartedAt.set(inst.id, Date.now());
        }
      } else {
        instanceRunStartedAt.delete(inst.id);
      }
    }
    for (const id of Array.from(instanceRunStartedAt.keys())) {
      if (!runningIds.has(id)) {
        instanceRunStartedAt.delete(id);
      }
    }
  }, [instances]);

  // Auto-open log drawer when starting execution (matches Artideck 02b)
  useEffect(() => {
    if (isRunning && !prevRunningRef.current) {
      setLogsOpen(true);
    }
    prevRunningRef.current = isRunning;
  }, [isRunning, setLogsOpen]);

  useEffect(() => {
    if (!isRunning || !activeId) {
      setRunElapsedSec(0);
      return;
    }
    if (!instanceRunStartedAt.has(activeId)) {
      instanceRunStartedAt.set(activeId, Date.now());
    }
    const updateElapsed = () => {
      const startedAt = instanceRunStartedAt.get(activeId);
      setRunElapsedSec(startedAt ? Math.max(0, Math.floor((Date.now() - startedAt) / 1000)) : 0);
    };
    updateElapsed();
    const timer = window.setInterval(updateElapsed, 1000);
    return () => window.clearInterval(timer);
  }, [isRunning, activeId]);

  const enabledCount = useMemo(
    () => tasks.filter((task) => task.enabled || task.runOnce).length,
    [tasks],
  );

  const instanceId = activeInstance?.id ?? '';
  const currentControllerName =
    selectedController[instanceId] ||
    activeInstance?.controllerName ||
    projectInterface?.controller[0]?.name;
  const currentResourceName =
    selectedResource[instanceId] ||
    activeInstance?.resourceName ||
    projectInterface?.resource[0]?.name;
  const isBackgroundMode = isBackgroundModeEnabled(globalOptionValues, projectInterface);

  const allEnabled = useMemo(() => {
    if (tasks.length === 0) return false;
    const compatible = tasks.filter((task) => {
      const def = projectInterface?.task.find((td) => td.name === task.taskName);
      return (
        isTaskCompatible(def, currentControllerName, currentResourceName) &&
        isTaskBackgroundAllowed(task.taskName, isBackgroundMode)
      );
    });
    return compatible.length > 0 && compatible.every((task) => task.enabled);
  }, [tasks, projectInterface, currentControllerName, currentResourceName, isBackgroundMode]);

  const someEnabled = enabledCount > 0 && !allEnabled;

  const statusMap = activeInstance ? instanceTaskRunStatus[activeInstance.id] : undefined;
  const runProgress = useMemo(() => {
    if (!isRunning) return null;
    const map = statusMap ?? {};
    const activeTasks = tasks.filter((task) => task.enabled || task.runOnce || map[task.id]);
    const total = Math.max(activeTasks.length, 1);
    const completed = activeTasks.filter(
      (task) => map[task.id] === 'succeeded' || map[task.id] === 'failed',
    ).length;
    const currentIndex = Math.min(completed + 1, total);
    return { currentIndex, completed, total };
  }, [isRunning, statusMap, tasks]);

  const connectionStatus = activeInstance ? instanceConnectionStatus[activeInstance.id] : undefined;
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

  return (
    <div key="main-view" className="flex-1 min-h-0 flex flex-col overflow-hidden bg-bg-canvas">
      {/* Artideck 64px Page Header (02a-idle / 02b-running / 02c-add-task) */}
      <header className="mp-page-header">
        <div className="mp-page-header-left">
          <h1
            className="mp-page-title !shrink min-w-0 truncate"
            title={activeInstance?.name ?? t('instance.defaultName')}
          >
            {activeInstance?.name ?? t('instance.defaultName')}
          </h1>
          {isRunning && runProgress && (
            <div className="hidden lg:inline-flex items-center gap-2 text-[13px] text-text-secondary tabular-nums truncate">
              <span className="w-2 h-2 rounded-full bg-accent task-running-indicator shrink-0" />
              <span className="font-semibold text-accent">{t('redesign.nav.running')}</span>
              <span className="text-text-muted">·</span>
              <span>
                {runProgress.currentIndex} / {runProgress.total}
              </span>
              <span className="text-text-muted">·</span>
              <span className="font-mono text-text-muted">{formatElapsed(runElapsedSec)}</span>
            </div>
          )}
        </div>

        <div className="mp-page-header-right">
          {/* Game Window Connection trigger button (02a warn / 02b connected / 02f popover) */}
          <button
            id="desktop-connect-trigger"
            type="button"
            data-connect-trigger="true"
            onClick={(e) => toggleConnectPopover(e.currentTarget)}
            aria-expanded={connectPopoverOpen}
            className={clsx(
              'mp-btn mp-btn-sm max-w-[148px] lg:max-w-[200px]',
              !isConnected && !isConnecting && 'mp-btn-warn',
              connectPopoverOpen && '!border-accent !bg-[var(--mp-accent-soft)] !text-accent',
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
                ? deviceLabel || t('controller.connected')
                : isConnecting
                  ? t('controller.connecting')
                  : deviceLabel || t('connection.title')}
            </span>
            {connectPopoverOpen ? (
              <ChevronUp className="w-3.5 h-3.5 shrink-0 opacity-70" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5 shrink-0 opacity-70" />
            )}
          </button>

          {/* Portal destination for persistent desktop Toolbar header actions (Schedule + Start/Stop) */}
          <div ref={setToolbarSlotEl} className="inline-flex items-center gap-2 shrink-0" />
        </div>
      </header>

      {/* Split Workspace: Queue column (404 / 332 / 276px) + Fluid Right Pane (TaskDetailPanel or AddTaskPanel) */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        <section
          id="task-queue-area"
          aria-label={t('taskList.title', 'Task Queue')}
          className="w-[var(--mp-queue-width)] shrink-0 border-r border-border flex flex-col min-h-0 bg-bg-canvas overflow-hidden"
        >
          {/* 44px Artideck .queue-head */}
          <div className="h-11 shrink-0 px-4 lg:px-5 border-b border-border flex items-center justify-between gap-2 text-[13px] text-text-secondary select-none">
            {isRunning && runProgress ? (
              <>
                <span className="tabular-nums text-[12.5px] text-text-secondary truncate">
                  {enabledCount}/{tasks.length} 已选 · 按顺序执行
                </span>
                <span className="tabular-nums text-[12px] text-text-muted shrink-0">
                  已完成 {runProgress.completed}/{runProgress.total}
                </span>
              </>
            ) : (
              <>
                <button
                  type="button"
                  disabled={!activeInstance || tasks.length === 0 || isRunning}
                  onClick={() => activeInstance && selectAllTasks(activeInstance.id, !allEnabled)}
                  className="inline-flex items-center gap-2.5 text-[13px] text-text-secondary hover:text-text-primary disabled:opacity-45 disabled:cursor-not-allowed transition-colors"
                  title={allEnabled ? t('taskList.deselectAll') : t('taskList.selectAll')}
                >
                  <span
                    className={clsx(
                      'w-4 h-4 rounded-[4px] inline-flex items-center justify-center border transition-colors shrink-0',
                      allEnabled || someEnabled
                        ? 'bg-accent border-accent text-on-accent'
                        : 'bg-bg-elevated border-border-strong',
                    )}
                  >
                    {allEnabled ? (
                      <Check className="w-3 h-3 stroke-[2.5]" />
                    ) : someEnabled ? (
                      <Minus className="w-3 h-3 stroke-[2.5]" />
                    ) : null}
                  </span>
                  <span className="tabular-nums">
                    {enabledCount}/{tasks.length} 已选
                  </span>
                </button>

                <button
                  id="add-task-button"
                  type="button"
                  onClick={toggleAddTaskPanel}
                  className={clsx(
                    'inline-flex items-center gap-[5px] text-[13px] leading-5 font-semibold px-2 py-[3px] rounded-[6px] transition-colors whitespace-nowrap',
                    showAddTaskPanel
                      ? 'bg-[var(--mp-selected-bg)] text-text-primary'
                      : 'text-accent hover:bg-bg-hover',
                  )}
                  title={t('taskList.addTask')}
                >
                  <Plus className="w-4 h-4 shrink-0" strokeWidth={1.75} />
                  <span>{t('taskList.addTask')}</span>
                </button>
              </>
            )}
          </div>

          <TaskList
            desktopMode
            selectedTaskId={showAddTaskPanel ? null : (resolvedSelectedTask?.id ?? null)}
            onSelectTask={(taskId) => {
              if (showAddTaskPanel) setShowAddTaskPanel(false);
              if (activeInstance) setSelectedTaskId(activeInstance.id, taskId);
            }}
          />
        </section>

        <section
          aria-label={
            showAddTaskPanel
              ? t('taskList.addTask')
              : tasks.length === 0
                ? t('preset.emptyTitle')
                : t('taskItem.options', 'Task Options')
          }
          className="flex-1 min-w-0 flex flex-col min-h-0 bg-bg-canvas overflow-hidden"
        >
          {showAddTaskPanel ? (
            <AddTaskPanel desktopMode onDone={() => setShowAddTaskPanel(false)} />
          ) : activeInstance && tasks.length === 0 ? (
            <EmptyInstanceGuide
              instanceId={activeInstance.id}
              variant="pane"
              disabled={isRunning}
              onAddTask={() => setShowAddTaskPanel(true)}
            />
          ) : (
            activeInstance && (
              <TaskDetailPanel
                instanceId={activeInstance.id}
                task={resolvedSelectedTask}
                runElapsedSec={runElapsedSec}
                runProgress={runProgress}
              />
            )
          )}
        </section>
      </div>

      {/* Collapsible bottom logs drawer aligned flush with 40px sidebar footer */}
      <LogsPanel drawerMode drawerOpen={logsOpen} onToggleDrawer={toggleLogs} />
    </div>
  );
}
