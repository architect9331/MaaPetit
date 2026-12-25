import type { TFunction } from 'i18next';
import { toast } from 'sonner';

/** 点一下就生效的批量操作：提示里带 8 秒的「撤销」，代替事先弹窗确认 */
export function undoToast(message: string, undo: () => void, t: TFunction): void {
  let undone = false;
  toast.success(message, {
    duration: 8000,
    action: {
      label: t('handbook.batchUndo'),
      onClick: () => {
        if (undone) return;
        undone = true;
        undo();
      },
    },
  });
}
