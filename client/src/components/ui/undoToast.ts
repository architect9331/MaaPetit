import type { TFunction } from 'i18next';
import { toast } from 'sonner';

/** 点一下就生效的批量操作：提示里带 8 秒的「撤销」，代替事先弹窗确认。返回收起它的办法：能撤销的那一页关掉时用 */
export function undoToast(message: string, undo: () => unknown, t: TFunction): () => void {
  let over = false;
  const id = toast.success(message, {
    duration: 8000,
    action: {
      label: t('handbook.batchUndo'),
      onClick: () => {
        if (over) return;
        over = true;
        undo();
      },
    },
  });
  return () => {
    over = true;
    toast.dismiss(id);
  };
}
