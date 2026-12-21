/** How many fishing sessions stay visible while the detail list is collapsed. */
const SESSION_COLLAPSED_COUNT = 3;

function startedAtMs(value: string | null | undefined): number {
  const time = Date.parse(value ?? '');
  return Number.isFinite(time) ? time : Number.NEGATIVE_INFINITY;
}

/**
 * Keep the order already produced by `filteredSessions` when it is newest-first.
 * Older ledgers can be written out of order, so fall back to a stable started_at
 * descending sort in that case (never mutates the input).
 */
export function orderSessionsNewestFirst<T extends { started_at?: string | null }>(
  sessions: readonly T[],
): readonly T[] {
  for (let i = 1; i < sessions.length; i += 1) {
    if (startedAtMs(sessions[i].started_at) > startedAtMs(sessions[i - 1].started_at)) {
      return [...sessions].sort((a, b) => {
        const ta = startedAtMs(a.started_at);
        const tb = startedAtMs(b.started_at);
        return ta === tb ? 0 : tb - ta;
      });
    }
  }
  return sessions;
}

export interface CollapsedSessionList<T> {
  /** Sessions to render for the current expanded/collapsed state. */
  visible: readonly T[];
  /** Whether a collapse toggle is needed at all. */
  hasMore: boolean;
  /** Sessions the collapsed state leaves out; 0 when everything fits. */
  hiddenCount: number;
}

/**
 * Apply the session list's collapse rule to the already-filtered sessions.
 * Only `visible` is truncated; callers keep using the full list for counts
 * and profit calculations.
 */
export function collapseSessions<T extends { started_at?: string | null }>(
  sessions: readonly T[],
  expanded: boolean,
): CollapsedSessionList<T> {
  const ordered = orderSessionsNewestFirst(sessions);
  const hiddenCount = Math.max(0, ordered.length - SESSION_COLLAPSED_COUNT);
  return {
    visible: expanded ? ordered : ordered.slice(0, SESSION_COLLAPSED_COUNT),
    hasMore: hiddenCount > 0,
    hiddenCount,
  };
}
