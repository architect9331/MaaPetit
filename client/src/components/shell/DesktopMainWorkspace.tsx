import { useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { SlidersHorizontal } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useAppStore } from '@/stores/appStore';
import { TaskList, AddTaskPanel, LogsPanel } from '@/components';
import { TaskDetailPanel } from '@/components/TaskItem';
import { isTaskAvailable } from '@/utils/developerTasks';
import { useShell } from './ShellContext';

export function DesktopMainWorkspace() {
  const { t } = useTranslation();
  const {
    showAddTaskPanel,
    setToolbarSlotEl,
    getSelectedTaskId,
    setSelectedTaskId,
    logsOpen,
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
    devMode,
  } = useAppStore(
    useShallow((state) => ({
      activeInstanceId: state.activeInstanceId,
      instances: state.instances,
      instanceConnectionStatus: state.instanceConnectionStatus,
      instanceTaskRunStatus: state.instanceTaskRunStatus,
      projectInterface: state.projectInterface,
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

  const enabledCount = useMemo(
    () => tasks.filter((task) => task.enabled || task.runOnce).length,
    [tasks],
  );
  const connectionStatus = activeInstance ? instanceConnectionStatus[activeInstance.id] : undefined;
  const isConnected = connectionStatus === 'Connected';

  return (
    <div key="main-view" className="flex-1 min-h-0 flex flex-col overflow-hidden bg-bg-canvas">
      {/* 64px Page Header */}
      <header className="h-16 shrink-0 px-6 border-b border-border bg-bg-elevated dark:bg-bg-canvas flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <h1 className="text-[18px] font-semibold leading-6 text-text-primary truncate">
            {activeInstance?.name ?? t('instance.defaultName')}
          </h1>
          <span className="text-xs tabular-nums text-text-muted shrink-0">
            {enabledCount} / {tasks.length}
          </span>
          {activeInstance?.isRunning && (
            <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-xs font-medium bg-[var(--mp-accent-soft)] text-accent shrink-0">
              <span className="w-1.5 h-1.5 rounded-full bg-accent task-running-indicator" />
              {t('redesign.nav.running')}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            data-connect-trigger="true"
            onClick={toggleConnectPopover}
            aria-expanded={connectPopoverOpen}
            className={clsx(
              'mp-btn mp-btn-sm',
              connectPopoverOpen && 'border-accent bg-[var(--mp-accent-soft)] text-accent',
            )}
          >
            <span
              className={clsx(
                'w-2 h-2 rounded-full shrink-0',
                isConnected ? 'bg-success' : 'bg-warning',
              )}
            />
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span>{t('connection.title')}</span>
          </button>
        </div>
      </header>

      {/* Split Workspace: responsive Queue (404/340/310px) + Fluid Right TaskDetailPanel */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        <section
          aria-label={t('taskList.title', 'Task Queue')}
          className="w-[var(--mp-queue-width)] shrink-0 border-r border-border flex flex-col min-h-0 bg-bg-canvas overflow-hidden"
        >
          <TaskList
            desktopMode
            selectedTaskId={resolvedSelectedTask?.id ?? null}
            onSelectTask={(taskId) => {
              if (activeInstance) setSelectedTaskId(activeInstance.id, taskId);
            }}
          />

          <div
            data-add-task-clip="true"
            aria-hidden={!showAddTaskPanel}
            inert={!showAddTaskPanel || undefined}
            className={clsx(
              'grid transition-[grid-template-rows] duration-150 ease-out shrink-0',
              showAddTaskPanel && 'max-h-[52%]',
            )}
            style={{ gridTemplateRows: showAddTaskPanel ? '1fr' : '0fr' }}
          >
            <div className="overflow-y-auto min-h-0">
              <AddTaskPanel />
            </div>
          </div>

          {/* Portal destination for the unique persistent desktop Toolbar host */}
          <div ref={setToolbarSlotEl} className="shrink-0" />
        </section>

        <section
          aria-label={t('taskItem.options', 'Task Options')}
          className="flex-1 min-w-0 flex flex-col min-h-0 bg-bg-canvas overflow-hidden"
        >
          {activeInstance && (
            <TaskDetailPanel instanceId={activeInstance.id} task={resolvedSelectedTask} />
          )}
        </section>
      </div>

      {/* Collapsible bottom logs drawer aligned with 40px sidebar footer */}
      <LogsPanel drawerMode drawerOpen={logsOpen} onToggleDrawer={toggleLogs} />
    </div>
  );
}
