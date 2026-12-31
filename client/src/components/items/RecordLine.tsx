import clsx from 'clsx';
import type { RecordNotice } from '@/records/account/store';

const COLORS = { wait: 'text-text-secondary', warning: 'text-warning', error: 'text-error' } as const;

/** What there is to say of a record (`records/account/recordNotice.ts`), in a window or beside a part of a page. For the page itself it stands under the head (`PageNotices`) */
export function RecordLine({ notice }: { notice: RecordNotice | null }) {
  return notice && (
    <p role={notice.tone === 'wait' ? 'status' : 'alert'} data-record-line={notice.tone} className={clsx('text-xs [overflow-wrap:anywhere]', COLORS[notice.tone])}>
      {notice.text}
    </p>
  );
}
