import { handbookOf, inHandbook, planOfSync, type AlbumGroup, type AlbumResults, type AlbumSyncPlan } from '@/records/album/albumSync';
import type { MarkId } from '@/records/marks/handbookMarks';

/** What a sync plans when these are marked, all of them since before the scan. Nobody has marked anything in the other groups */
export function planOf(results: AlbumResults, marks: Partial<Record<AlbumGroup, readonly MarkId[]>> = {}): AlbumSyncPlan {
  return planOfSync(results, (group) => {
    const marked = new Set(marks[group] ?? (inHandbook(group) ? handbookOf(group).assumed : []));
    return { marked, begun: group in marks, askable: group in marks ? marked : new Set() };
  });
}
