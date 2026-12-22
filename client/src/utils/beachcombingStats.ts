import type { HarvestSessionEntry } from './harvestStats';
import { calcCatchesPerHour } from './fishingStats';

export function autoShoreSessions(rows: HarvestSessionEntry[] = []) {
  return rows.filter(row => row.kind === 'shore' && row.mode === 'beachcombing')
    .sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at));
}

export function liveSession(row: HarvestSessionEntry, now: number) {
  if (row.status !== 'running' || row.ended_at) return false;
  const age = now - Date.parse(row.updated_at || row.started_at);
  return age >= -5000 && age < 90000;
}

export function beachSummary(rows: HarvestSessionEntry[], now: number) {
  const species = new Map<string, number>();
  let count = 0;
  let seconds = 0;
  for (const row of rows) {
    count += row.catches;
    seconds += row.duration_secs;
    if (liveSession(row, now) && row.updated_at) {
      seconds += Math.max(0, Math.floor((now - Date.parse(row.updated_at)) / 1000));
    }
    for (const [name, qty] of Object.entries(row.species ?? {})) {
      if (qty > 0) species.set(name, (species.get(name) ?? 0) + qty);
    }
  }
  const items = [...species].sort((a, b) => b[1] - a[1]);
  const latest = rows.find(row => row.last_catch?.name)?.last_catch;
  const rate = seconds < 30 ? null : calcCatchesPerHour(count, seconds);
  return { count, seconds, items, latest, rate };
}
