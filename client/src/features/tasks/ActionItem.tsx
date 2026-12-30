import { DisclosureChevron } from '@/components/ui/Disclosure';
import { isTauri } from '@/utils/paths';
import { useState, useMemo, useCallback, useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import {
  hasLegacyUnidentifiedLockedPreAction,
  hasLockedSecrets,
  isDesktopSealedSecretValue,
  isPreActionLocked,
  isSealedSecretValue,
} from '@/utils/lockedSecrets';
import { X, GripVertical } from 'lucide-react';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useAppStore } from '@/stores/appStore';
import { useShallow } from 'zustand/react/shallow';
import { ContextMenu, useContextMenu } from '@/components/ui/ContextMenu';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { buildListItemMenuItems, InlineNameEditor } from './listItemShared';
import type { ActionConfig } from '@/types/interface';
import clsx from 'clsx';
import { FileField, TextField, SwitchField } from '@/components/ui/FormControls';

interface ActionItemProps {
  instanceId: string;
  action: ActionConfig;
  disabled?: boolean;
  canReorder?: boolean;
  index: number;
  total: number;
}

const defaultValues: Omit<ActionConfig, 'id'> = {
  enabled: false,
  program: '',
  args: '',
  waitForExit: false,
  skipIfRunning: true,
  useCmd: false,
};

/** 参数预览标签 */
function ActionPreviewTag({ label, on }: { label: string; on: boolean }) {
  return (
    <span
      className="inline-flex items-center gap-1 px-1.5 py-0.5 text-xs rounded-lg text-text-tertiary max-w-[140px]"
      data-mp-tooltip={`${label}: ${on ? 'ON' : 'OFF'}`}
    >
      <span className="truncate">{label}</span>
      <span
        className={clsx(
          'w-1.5 h-1.5 rounded-full flex-shrink-0',
          on ? 'bg-success/70' : 'bg-text-muted/50',
        )}
      />
    </span>
  );
}

export function ActionItem({
  instanceId,
  action,
  disabled,
  canReorder,
  index,
  total,
}: ActionItemProps) {
  const { t } = useTranslation();
  const {
    updatePreAction,
    removePreAction,
    renamePreAction,
    duplicatePreAction,
    reorderPreActions,
    lockedSecrets,
    confirmBeforeDelete,
    backendOS,
  } = useAppStore(
    useShallow((state) => ({
      updatePreAction: state.updatePreAction,
      removePreAction: state.removePreAction,
      renamePreAction: state.renamePreAction,
      duplicatePreAction: state.duplicatePreAction,
      reorderPreActions: state.reorderPreActions,
      lockedSecrets: state.lockedSecrets,
      confirmBeforeDelete: state.confirmBeforeDelete,
      backendOS: state.backendOS,
    })),
  );

  // useCmd 仅 Windows 后端支持（后端 utils.rs 按 cfg!(target_os = "windows") 消费）
  // 后端 OS 未知（纯前端 dev 预览）时回退到浏览器判断，保持既有行为
  const isWindowsBackend = backendOS
    ? backendOS === 'windows'
    : navigator.userAgent.toLowerCase().includes('win');

  const [expanded, setExpanded] = useState(false);
  const panelId = useId();
  const enabledId = useId();
  const expandButtonRef = useRef<HTMLButtonElement>(null);
  const [isEditing, setIsEditing] = useState(false);
  const [editName, setEditName] = useState('');
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const { state: menuState, show: showMenu, hide: hideMenu } = useContextMenu();

  const sortable = canReorder && !disabled && !hasLegacyUnidentifiedLockedPreAction(lockedSecrets, instanceId);
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
    id: action.id,
    disabled: !sortable,
  });

  const constrainedTransform = transform ? { ...transform, x: 0, scaleX: 1, scaleY: 1 } : null;

  const style = {
    transform: CSS.Transform.toString(constrainedTransform),
    transition,
  };

  const currentAction = useMemo<ActionConfig>(() => ({ ...defaultValues, ...action }), [action]);

  const defaultTitle = t('action.preAction');
  const displayName = currentAction.customName || defaultTitle;
  const actionName = total > 1 ? `${displayName} ${index + 1}` : displayName;
  const hasConfig = currentAction.program.trim().length > 0;

  const handleRemove = () => {
    if (disabled) return;
    if (confirmBeforeDelete) {
      setShowDeleteConfirm(true);
    } else {
      removePreAction(instanceId, action.id);
    }
  };

  const updateAction = (updates: Partial<ActionConfig>) => {
    updatePreAction(instanceId, action.id, updates);
  };

  const toggleExpanded = useCallback(() => {
    // The context menu can also collapse the panel while a field has focus.
    if (expanded) expandButtonRef.current?.focus({ preventScroll: true });
    setExpanded(!expanded);
  }, [expanded]);

  const handleSaveEdit = () => {
    renamePreAction(instanceId, action.id, editName.trim());
    setIsEditing(false);
  };

  const handleCancelEdit = () => {
    setIsEditing(false);
    setEditName('');
  };

  // 右键菜单
  const handleContextMenu = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();

      const menuItems = buildListItemMenuItems({
        labels: {
          duplicate: t('contextMenu.duplicateAction'),
          rename: t('contextMenu.renameAction'),
          enable: t('contextMenu.enableAction'),
          disable: t('contextMenu.disableAction'),
          expand: t('contextMenu.expandAction'),
          collapse: t('contextMenu.collapseAction'),
          moveUp: t('contextMenu.moveUp'),
          moveDown: t('contextMenu.moveDown'),
          moveToTop: t('contextMenu.moveToTop'),
          moveToBottom: t('contextMenu.moveToBottom'),
          delete: t('contextMenu.deleteAction'),
        },
        isEnabled: currentAction.enabled,
        isExpanded: expanded,
        isFirst: index === 0,
        isLast: index === total - 1,
        isLocked: !!disabled,
        onDuplicate: () => duplicatePreAction(instanceId, action.id),
        onRename: () => {
          setEditName(currentAction.customName || '');
          setIsEditing(true);
        },
        onToggle: () => updateAction({ enabled: !currentAction.enabled }),
        onExpand: toggleExpanded,
        onMoveUp: () => {
          if (!hasLegacyUnidentifiedLockedPreAction(lockedSecrets, instanceId)) {
            reorderPreActions(instanceId, index, index - 1);
          }
        },
        onMoveDown: () => {
          if (!hasLegacyUnidentifiedLockedPreAction(lockedSecrets, instanceId)) {
            reorderPreActions(instanceId, index, index + 1);
          }
        },
        onMoveToTop: () => {
          if (!hasLegacyUnidentifiedLockedPreAction(lockedSecrets, instanceId)) {
            reorderPreActions(instanceId, index, 0);
          }
        },
        onMoveToBottom: () => {
          if (!hasLegacyUnidentifiedLockedPreAction(lockedSecrets, instanceId)) {
            reorderPreActions(instanceId, index, total - 1);
          }
        },
        onDelete: handleRemove,
      });

      showMenu(e, menuItems);
    },
    [
      t,
      action.id,
      instanceId,
      index,
      total,
      disabled,
      expanded,
      toggleExpanded,
      currentAction.enabled,
      currentAction.customName,
      duplicatePreAction,
      reorderPreActions,
      updateAction,
      showMenu,
      handleRemove,
      lockedSecrets,
    ],
  );

  return (
    <div
      ref={setNodeRef}
      style={style}
      onContextMenu={handleContextMenu}
      className={clsx(
        'group rounded-lg border overflow-hidden transition-shadow flex-shrink-0',
        currentAction.enabled
          ? 'bg-bg-secondary border-border'
          : 'bg-bg-secondary/50 border-border/50',
        disabled && 'opacity-50',
        isDragging && 'opacity-50 shadow-lg z-10',
      )}
    >
      {/* 头部 */}
      <div className="flex items-center gap-2 p-3">
        {/* 拖拽手柄 */}
        <button
          type="button"
          ref={setActivatorNodeRef}
          {...attributes}
          {...listeners}
          disabled={!sortable}
          aria-label={`${t('taskList.dragToReorder')} · ${actionName}`}
          className={clsx(
            'p-1 rounded-lg',
            sortable
              ? 'cursor-grab active:cursor-grabbing hover:bg-bg-hover'
              : 'opacity-30 cursor-not-allowed',
          )}
        >
          <GripVertical className="w-4 h-4 text-text-muted" />
        </button>

        {/* 启用复选框 */}
        <input
          id={enabledId}
          type="checkbox"
          aria-label={`${t('contextMenu.enableAction')} · ${actionName}`}
          checked={currentAction.enabled}
          onChange={event => updateAction({ enabled: event.currentTarget.checked })}
          disabled={disabled}
          className={clsx(
            'w-4 h-4 shrink-0 rounded-lg border-border-strong',
            disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer',
          )}
        />

        {/* 名称 + 展开区域 */}
        <div className="flex-1 flex items-center min-w-0">
          {isEditing ? (
            <InlineNameEditor
              value={editName}
              onChange={setEditName}
              onSave={handleSaveEdit}
              onCancel={handleCancelEdit}
              placeholder={defaultTitle}
            />
          ) : (
            <>
              {/* 名称：点击切换启用 */}
              <label
                htmlFor={enabledId}
                className={clsx(
                  'flex items-center gap-1 min-w-0 overflow-hidden',
                  disabled ? 'cursor-not-allowed' : 'cursor-pointer',
                )}
              >
                <span
                  className={clsx(
                    'min-w-0 text-sm font-medium truncate',
                    currentAction.enabled ? 'text-text-primary' : 'text-text-muted',
                  )}
                >
                  {displayName}
                </span>
                {currentAction.customName && (
                  <span className="min-w-0 truncate text-xs text-text-muted">({defaultTitle})</span>
                )}
              </label>

              {/* 展开/折叠点击区域（含参数预览） */}
              <button
                ref={expandButtonRef}
                type="button"
                aria-expanded={expanded}
                aria-controls={panelId}
                aria-label={`${t(expanded ? 'contextMenu.collapseAction' : 'contextMenu.expandAction')} · ${actionName}`}
                onClick={toggleExpanded}
                className="ml-1.5 flex-1 min-w-6 flex items-center self-stretch min-h-[28px] cursor-pointer rounded-lg"
              >
                {!expanded && hasConfig && (
                  <span className="flex-1 flex items-center gap-1.5 overflow-hidden">
                    <span className="inline-flex items-center px-1.5 py-0.5 text-xs rounded-lg text-text-tertiary max-w-[180px] truncate">
                      {currentAction.program.split(/[/\\]/).pop()}
                    </span>
                    <ActionPreviewTag
                      label={t('action.waitForExit')}
                      on={currentAction.waitForExit}
                    />
                    <ActionPreviewTag
                      label={t('action.skipIfRunning')}
                      on={currentAction.skipIfRunning}
                    />
                  </span>
                )}
                <span className="flex shrink-0 items-center justify-end pl-2 ml-auto">
                  <DisclosureChevron expanded={expanded} />
                </span>
              </button>
            </>
          )}
        </div>

        {/* 删除按钮 */}
        {!disabled && !isEditing && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              handleRemove();
            }}
            className={clsx(
              'p-1 rounded-lg opacity-0 group-hover:opacity-100 group-focus-within:opacity-100',
              '[@media(hover:none)]:opacity-100 any-pointer-coarse:opacity-100 transition-colors',
              'text-text-muted hover:bg-error/10 hover:text-error',
            )}
            data-mp-tooltip="" aria-label={`${t('common.delete')} · ${actionName}`}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {/* 展开面板 */}
      <div
        id={panelId}
        inert={!expanded}
        className="grid transition-[grid-template-rows] duration-150 ease-out"
        style={{ gridTemplateRows: expanded ? '1fr' : '0fr' }}
      >
        <div className={clsx('min-h-0', expanded ? 'overflow-visible' : 'overflow-hidden')}>
          <div className="border-t border-border bg-bg-tertiary p-3 space-y-3">
            {isTauri() && <>
            <FileField
              label={t('action.program')}
              value={currentAction.program}
              onChange={(v) => updateAction({ program: v })}
              placeholder={t('action.programPlaceholder')}
              disabled={disabled}
            />
            {(() => {
              const argsLocked =
                isPreActionLocked(lockedSecrets, instanceId, currentAction.id) ||
                isDesktopSealedSecretValue(currentAction.args) ||
                hasLockedSecrets(lockedSecrets);
              return (
                <TextField
                  label={t('action.args')}
                  value={isSealedSecretValue(currentAction.args) ? '' : currentAction.args}
                  onChange={(v) => {
                    if (!argsLocked) updateAction({ args: v });
                  }}
                  placeholder={
                    argsLocked ? t('config.lockedSecretPlaceholder') : t('action.argsPlaceholder')
                  }
                  disabled={disabled || argsLocked}
                />
              );
            })()}
            </>}
            <SwitchField
              label={t('action.waitForExit')}
              hint={t('action.waitForExitHintPre')}
              value={currentAction.waitForExit}
              onChange={(v) => updateAction({ waitForExit: v })}
              disabled={disabled}
            />
            <SwitchField
              label={t('action.skipIfRunning')}
              hint={t('action.skipIfRunningHint')}
              value={currentAction.skipIfRunning}
              onChange={(v) => updateAction({ skipIfRunning: v })}
              disabled={disabled}
            />
            {isTauri() && isWindowsBackend && (
              <SwitchField
                label={t('action.useCmd')}
                hint={t('action.useCmdHint')}
                value={currentAction.useCmd}
                onChange={(v) => updateAction({ useCmd: v })}
                disabled={disabled}
              />
            )}
          </div>
        </div>
      </div>

      {/* 右键菜单 */}
      {menuState.isOpen && (
        <ContextMenu items={menuState.items} position={menuState.position} onClose={hideMenu} />
      )}

      {/* 删除确认弹窗 */}
      <ConfirmDialog
        open={showDeleteConfirm}
        title={t('action.removeConfirmTitle')}
        message={t('action.removeConfirmMessage')}
        cancelText={t('common.cancel')}
        confirmText={t('common.delete')}
        destructive
        onCancel={() => setShowDeleteConfirm(false)}
        onConfirm={() => {
          setShowDeleteConfirm(false);
          removePreAction(instanceId, action.id);
        }}
      />
    </div>
  );
}
