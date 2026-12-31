import { useTranslation } from 'react-i18next';
import {
  ChevronUp,
  ChevronDown,
  ChevronsUp,
  ChevronsDown,
  X,
  Check,
  Copy,
  Edit3,
  Trash2,
  ToggleLeft,
  ToggleRight,
} from 'lucide-react';
import type { MenuItem } from '@/components/ui/ContextMenu';
import clsx from 'clsx';

// ---------------------------------------------------------------------------
// 右键菜单构建器 — TaskItem 和 ActionItem 复用
// ---------------------------------------------------------------------------

export interface ListItemMenuLabels {
  duplicate: string;
  rename: string;
  enable: string;
  disable: string;
  expand: string;
  collapse: string;
  moveUp: string;
  moveDown: string;
  moveToTop: string;
  moveToBottom: string;
  delete: string;
}

export interface ListItemMenuConfig {
  labels: ListItemMenuLabels;
  /** 当前是否启用 */
  isEnabled: boolean;
  /** 当前是否展开 */
  isExpanded: boolean;
  /** 是否能展开（无内容时为 false 可隐藏此菜单项） */
  canExpand?: boolean;
  /** 是否位于列表首位 */
  isFirst: boolean;
  /** 是否位于列表末位 */
  isLast: boolean;
  /** 项目不可修改（如实例运行中） */
  isLocked: boolean;

  onDuplicate: () => void;
  onRename: () => void;
  onToggle: () => void;
  onExpand: () => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onMoveToTop: () => void;
  onMoveToBottom: () => void;
  onDelete: () => void;
}

export function buildListItemMenuItems(cfg: ListItemMenuConfig): MenuItem[] {
  const { labels, isEnabled, isExpanded, canExpand = true, isFirst, isLast, isLocked } = cfg;

  return [
    {
      id: 'duplicate',
      label: labels.duplicate,
      icon: Copy,
      disabled: isLocked,
      onClick: cfg.onDuplicate,
    },
    {
      id: 'rename',
      label: labels.rename,
      icon: Edit3,
      onClick: cfg.onRename,
    },
    { id: 'divider-1', label: '', divider: true },
    {
      id: 'toggle',
      label: isEnabled ? labels.disable : labels.enable,
      icon: isEnabled ? ToggleLeft : ToggleRight,
      disabled: isLocked,
      onClick: cfg.onToggle,
    },
    ...(canExpand
      ? [
          {
            id: 'expand',
            label: isExpanded ? labels.collapse : labels.expand,
            icon: isExpanded ? ChevronUp : ChevronDown,
            onClick: cfg.onExpand,
          },
        ]
      : []),
    { id: 'divider-2', label: '', divider: true },
    {
      id: 'move-up',
      label: labels.moveUp,
      icon: ChevronUp,
      disabled: isFirst || isLocked,
      onClick: cfg.onMoveUp,
    },
    {
      id: 'move-down',
      label: labels.moveDown,
      icon: ChevronDown,
      disabled: isLast || isLocked,
      onClick: cfg.onMoveDown,
    },
    {
      id: 'move-top',
      label: labels.moveToTop,
      icon: ChevronsUp,
      disabled: isFirst || isLocked,
      onClick: cfg.onMoveToTop,
    },
    {
      id: 'move-bottom',
      label: labels.moveToBottom,
      icon: ChevronsDown,
      disabled: isLast || isLocked,
      onClick: cfg.onMoveToBottom,
    },
    { id: 'divider-3', label: '', divider: true },
    {
      id: 'delete',
      label: labels.delete,
      icon: Trash2,
      danger: true,
      disabled: isLocked,
      onClick: cfg.onDelete,
    },
  ];
}

// ---------------------------------------------------------------------------
// 内联重命名编辑器 — TaskItem 和 ActionItem 复用
// ---------------------------------------------------------------------------

interface InlineNameEditorProps {
  value: string;
  onChange: (value: string) => void;
  onSave: () => void;
  onCancel: () => void;
  placeholder: string;
  compact?: boolean;
}

export function InlineNameEditor({
  value,
  onChange,
  onSave,
  onCancel,
  placeholder,
  compact = false,
}: InlineNameEditorProps) {
  const { t } = useTranslation();
  return (
    <div
      className="flex-1 min-w-0 flex items-center gap-1"
      onClick={e => e.stopPropagation()}
      onBlur={e => {
        if (!e.currentTarget.contains(e.relatedTarget)) onSave();
      }}
      onKeyDown={e => {
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          onCancel();
        }
      }}
    >
      <input
        type="text"
        value={value}
        onChange={e => onChange(e.target.value)}
        onKeyDown={e => {
          if (e.key !== 'Enter' || e.nativeEvent.isComposing || e.keyCode === 229) return;
          e.preventDefault();
          e.stopPropagation();
          onSave();
        }}
        aria-label={placeholder}
        placeholder={placeholder}
        autoFocus
        className={clsx(
          'flex-1 min-w-0 text-sm rounded-lg border border-accent bg-bg-primary text-text-primary',
          compact ? 'px-1 py-0.5' : 'px-2 py-1 mp-field',
        )}
      />
      <button
        type="button"
        aria-label={t('common.save')}
        onMouseDown={e => e.preventDefault()}
        onClick={onSave}
        className="inline-flex size-6 shrink-0 items-center justify-center rounded-lg hover:bg-success/10 text-success"
      >
        <Check className="w-4 h-4" />
      </button>
      <button
        type="button"
        aria-label={t('common.cancel')}
        onMouseDown={e => e.preventDefault()}
        onClick={onCancel}
        className="inline-flex size-6 shrink-0 items-center justify-center rounded-lg hover:bg-error/10 text-error"
      >
        <X className="w-4 h-4" />
      </button>
    </div>
  );
}
