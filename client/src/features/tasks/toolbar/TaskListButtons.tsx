import { useTranslation } from 'react-i18next';
import { CheckSquare, Square, ChevronsUpDown, ChevronsDownUp, Plus } from 'lucide-react';
import clsx from 'clsx';

interface TaskListButtonsProps {
  empty: boolean;
  allEnabled: boolean;
  anyExpanded: boolean;
  hideCollapseAll: boolean;
  showAddPanel: boolean;
  handleSelectAll: () => void;
  handleCollapseAll: () => void;
  onToggleAddPanel: () => void;
}

export function TaskListButtons({
  empty,
  allEnabled,
  anyExpanded,
  hideCollapseAll,
  showAddPanel,
  handleSelectAll,
  handleCollapseAll,
  onToggleAddPanel,
}: TaskListButtonsProps) {
  const { t } = useTranslation();

  return (
    <div className="flex items-center gap-1 min-w-0 shrink-0">
      {/* 全选/取消全选 */}
      <button
        onClick={handleSelectAll}
        disabled={empty}
        className={clsx(
          'flex items-center gap-1.5 px-2 py-1.5 rounded-lg text-sm whitespace-nowrap shrink-0 transition-colors',
          empty
            ? 'text-text-muted cursor-not-allowed'
            : 'text-text-secondary hover:bg-bg-hover hover:text-text-primary',
        )}
        data-mp-tooltip={allEnabled ? t('taskList.deselectAll') : t('taskList.selectAll')}
      >
        {allEnabled ? <CheckSquare className="w-4 h-4 shrink-0" /> : <Square className="w-4 h-4 shrink-0" />}
        <span className="hidden @[360px]:inline">
          {allEnabled ? t('taskList.deselectAll') : t('taskList.selectAll')}
        </span>
      </button>

      {/* 展开/折叠 */}
      {!hideCollapseAll && (
        <button
          onClick={handleCollapseAll}
          disabled={empty}
          className={clsx(
            'flex items-center gap-1.5 px-2 py-1.5 rounded-lg text-sm whitespace-nowrap shrink-0 transition-colors',
            empty
              ? 'text-text-muted cursor-not-allowed'
              : 'text-text-secondary hover:bg-bg-hover hover:text-text-primary',
          )}
          data-mp-tooltip={anyExpanded ? t('taskList.collapseAll') : t('taskList.expandAll')}
        >
          {anyExpanded ? (
            <ChevronsDownUp className="w-4 h-4 shrink-0" />
          ) : (
            <ChevronsUpDown className="w-4 h-4 shrink-0" />
          )}
          <span className="hidden @[400px]:inline">
            {anyExpanded ? t('taskList.collapseAll') : t('taskList.expandAll')}
          </span>
        </button>
      )}

      {/* 添加任务 */}
      <button
        id="add-task-button"
        onClick={onToggleAddPanel}
        className={clsx(
          'flex items-center gap-1.5 px-2 py-1.5 rounded-lg text-sm whitespace-nowrap shrink-0 transition-colors',
          showAddPanel
            ? 'mp-btn-selected'
            : 'text-text-secondary hover:bg-bg-hover hover:text-text-primary',
        )}
        data-mp-tooltip={t('taskList.addTask')}
      >
        <Plus className="w-4 h-4 shrink-0" />
        <span className="hidden @[360px]:inline">{t('taskList.addTask')}</span>
      </button>
    </div>
  );
}
