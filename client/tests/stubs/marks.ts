import { loadMarks, useMarksStore } from '@/records/marks/handbookMarksStore';
import { forget } from './accountRecord';
import { marksHost } from './marksHost';

/** Nobody has marked anything, and no page has read anything yet */
export function freshMarks(): void {
  marksHost.reset();
  forget(useMarksStore);
}

/** These are marked, and the pages have read it */
export async function readMarked(...marked: Parameters<typeof marksHost.mark>[]): Promise<void> {
  for (const [handbook, ids, how] of marked) marksHost.mark(handbook, ids, how);
  await loadMarks();
}
