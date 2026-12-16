import { describe, expect, it } from 'vitest';
import { selectQqStatsSessions } from '@/utils/qqStatsReport';
import type {
  FishingSessionEntry,
  FishingStatsResponse,
} from '@/utils/fishingStats';

function session(id: string, status: string, run: string): FishingSessionEntry {
  return {
    id,
    session_id: id,
    mode: 'coastal',
    started_at: '2026-12-17T00:00:00+08:00',
    duration_secs: 0,
    status,
    casts: 0,
    catches: 0,
    gold_catches: 0,
    new_catches: 0,
    eats: 0,
    escaped: 0,
    timeouts: 0,
    meta: { maa_run_id: run, maa_task_id: 7 },
  };
}

const stats: FishingStatsResponse = {
  selected_key: 'default',
  accounts: [],
  stats: {
    schema_version: 1,
    scope: 'default',
    account_key: 'default',
    days: {
      '2026-12-17': {
        sessions: [
          session('current', 'running', 'run-current'),
          session('stale', 'running', 'run-old'),
          session('finished', 'completed', 'run-current'),
        ],
      },
      '2026-12-16': {
        sessions: [session('yesterday', 'completed', 'run-yesterday')],
      },
    },
  },
};

describe('Bot fishing report session selection', () => {
  it('progress is limited to the active auto-flow run', () => {
    const selected = selectQqStatsSessions('progress', stats, 'run-current', '2026-12-17');
    expect(selected.map((entry) => entry.id)).toEqual(['current']);
  });

  it('progress is empty when no auto-flow is active', () => {
    expect(selectQqStatsSessions('progress', stats, undefined, '2026-12-17')).toEqual([]);
  });

  it('summary includes every session of the current game day only', () => {
    const selected = selectQqStatsSessions('summary', stats, 'run-current', '2026-12-17');
    expect(selected.map((entry) => entry.id)).toEqual(['current', 'stale', 'finished']);
  });
});
