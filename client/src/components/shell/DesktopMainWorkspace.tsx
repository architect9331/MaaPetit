import { TaskList, AddTaskPanel, LogsPanel } from '@/components';
import { useShell } from './ShellContext';

export function DesktopMainWorkspace() {
  const { showAddTaskPanel, setToolbarSlotEl } = useShell();

  return (
    <div key="main-view" className="flex-1 min-h-0 flex overflow-hidden">
      <div className="flex-1 min-w-0 flex flex-col border-r border-border">
        <TaskList />

        <div
          className="grid transition-[grid-template-rows] duration-150 ease-out"
          style={{ gridTemplateRows: showAddTaskPanel ? '1fr' : '0fr' }}
        >
          <div className="overflow-hidden min-h-0">
            <AddTaskPanel />
          </div>
        </div>

        {/* Portal target for the single persistent desktop Toolbar host */}
        <div ref={setToolbarSlotEl} className="shrink-0" />
      </div>

      <div className="w-[340px] min-w-[260px] shrink-0 flex flex-col p-3 bg-bg-canvas overflow-hidden">
        <LogsPanel />
      </div>
    </div>
  );
}
