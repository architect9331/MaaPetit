import type { ReactNode, RefObject } from 'react';
import { ModalPortal } from './Modal';

export function WorkbenchModalShell({
  title,
  onClose,
  dialogRef,
  children,
}: {
  title: string;
  onClose: () => void;
  dialogRef: RefObject<HTMLDivElement | null>;
  children: ReactNode;
}) {
  return (
    <ModalPortal>
      <div
        className="fixed inset-0 z-[130] flex items-center justify-center bg-black/60 backdrop-blur-[3px] p-4 sm:p-6"
        onMouseDown={(event) => {
          if (event.target === event.currentTarget) onClose();
        }}
      >
        <div
          ref={dialogRef}
          data-mp-expand=""
          role="dialog"
          aria-modal="true"
          aria-label={title}
          tabIndex={-1}
          className="flex max-h-[90vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-border bg-bg-secondary shadow-2xl"
        >
          {children}
        </div>
      </div>
    </ModalPortal>
  );
}
