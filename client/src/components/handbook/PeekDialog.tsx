/**
 * 小卡的外框：在友邻手册里原地弹出，不销毁下面的页面。左上是图标和名字，右上角关闭，点外面或按 Esc 也关闭。
 */
import { useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import { ModalPortal, useModalFocusTrap } from '../ui/Modal';

interface Props {
  name: string;
  icon: ReactNode;
  /** 名字下面的一行小字 */
  note: ReactNode;
  onClose: () => void;
  children: ReactNode;
  'data-living-peek'?: string;
  'data-gift-item-peek'?: string;
}

export function PeekDialog({ name, icon, note, onClose, children, ...marks }: Props) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDivElement>(null);
  useModalFocusTrap({ containerRef: dialog, onEscape: onClose });
  return (
    <ModalPortal>
      {/* z-[165]：从礼物标签的清单（160）里点开时要压在清单上面，关掉后回到清单。 */}
      <div
        className="fixed inset-0 z-[165] grid place-items-center bg-black/50 p-4"
        onMouseDown={(event) => {
          if (event.target === event.currentTarget) onClose();
        }}
      >
        <div
          ref={dialog}
          role="dialog"
          aria-modal="true"
          aria-label={name}
          tabIndex={-1}
          {...marks}
          className="max-h-[80vh] w-full max-w-md space-y-3 overflow-y-auto rounded-2xl border border-border bg-bg-secondary p-4 text-text-primary shadow-2xl"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              {icon}
              <div className="min-w-0">
                <p className="font-bold [overflow-wrap:anywhere]">{name}</p>
                <p className="text-xs text-text-secondary">{note}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label={t('handbook.close')}
              className="rounded-lg border border-border bg-bg-primary p-1.5 text-text-secondary hover:border-accent/60"
            >
              <X size={16} />
            </button>
          </div>
          {children}
        </div>
      </div>
    </ModalPortal>
  );
}
