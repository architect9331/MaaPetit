import { describe, expect, it } from 'vitest';
import { autoShoreSessions, beachIsland, beachSummary, liveSession } from '../src/utils/beachcombingStats';
import type { HarvestSessionEntry } from '../src/utils/harvestStats';

const now = Date.parse('2026-12-21T11:00:00+08:00');
const first: HarvestSessionEntry = {
  id: '1', session_id: '1', kind: 'shore', mode: 'beachcombing', status: 'completed',
  started_at: '2026-12-21T10:00:00+08:00', duration_secs: 600, catches: 2, species: { 海胆: 2 },
  last_catch: { time: '2026-12-21T10:09:00+08:00', name: '海胆' },
};
const current: HarvestSessionEntry = {
  ...first, id: '2', session_id: '2', status: 'running', started_at: '2026-12-21T10:30:00+08:00',
  duration_secs: 1780, updated_at: '2026-12-21T10:59:40+08:00', species: { 海胆: 1, 草莓蟹: 1 },
  last_catch: { time: '2026-12-21T10:57:00+08:00', name: '草莓蟹' },
};
describe('automatic beachcombing sessions', () => {
  it('excludes assist and other tasks and uses elapsed seconds, not the average of rates', () => {
    const rows = autoShoreSessions([first, { ...first, mode: 'assist' }, current, { ...first, kind: 'insect' }]);
    expect(rows).toEqual([current, first]);
    expect(beachSummary(rows, now)).toMatchObject({
      count: 4, seconds: 2400, items: [['海胆', 3], ['草莓蟹', 1]], latest: current.last_catch, rate: 6,
    });
    expect(beachSummary([current], now).rate).toBe(4);
  });
  it('counts time with no catch and suppresses very short averages', () => {
    const empty = { ...first, duration_secs: 29, catches: 0, species: {}, last_catch: null };
    expect(beachSummary([empty], now).rate).toBeNull();
    expect(beachSummary([{ ...empty, duration_secs: 120 }], now).rate).toBe(0);
    expect(beachSummary([first, { ...empty, duration_secs: 600 }], now).rate).toBe(6);
  });
  it('stops extending an interrupted session and removes stale catches from the island', () => {
    const ledger = { days: { today: { sessions: [first, current] } } };
    expect(beachIsland(ledger, now)).toMatchObject({ name: '草莓蟹', catches: 2, hourly: 4 });
    expect(liveSession({ ...current, ended_at: current.updated_at }, now)).toBe(false);
    expect(beachIsland(ledger, now + 90000)).toBeNull();
    expect(beachSummary([current], now + 90000).seconds).toBe(1780);
  });
});
