import type { ReactNode } from 'react';
import clsx from 'clsx';

/** What the player has to know of all that a page shows */
export interface PageNotice {
  /** `wait`: it goes away by itself */
  tone: 'wait' | 'warning' | 'error';
  text: string;
  /** What the player can do about it, beside the text */
  controls?: ReactNode;
}

const LINES: Record<PageNotice['tone'], string> = {
  wait: 'border-border bg-bg-elevated/60 text-text-secondary',
  warning: 'border-warning/30 bg-warning/10 text-text-primary',
  error: 'border-error/30 bg-error/10 text-text-primary',
};

/** One line each, right under the head of the page. `className` has the size and the space at the sides */
export function PageNotices({ notices, className = 'px-3 md:px-6 text-xs' }: { notices: readonly (PageNotice | null)[]; className?: string }) {
  return notices.map((notice) => notice && (
    <div
      key={notice.text}
      data-page-notice={notice.tone}
      className={clsx('flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b py-2', LINES[notice.tone], className)}
    >
      <p role={notice.tone === 'wait' ? 'status' : 'alert'} className="min-w-0 [overflow-wrap:anywhere]">{notice.text}</p>
      {notice.controls}
    </div>
  ));
}
