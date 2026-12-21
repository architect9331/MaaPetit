import type { HarvestSessionEntry, HarvestKindLedger } from './harvestStats';
import { calcCatchesPerHour } from './fishingStats';
import type { HarvestActivity } from './harvestIsland';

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

export function beachIsland(ledger: HarvestKindLedger | undefined, now: number): HarvestActivity | null {
  const entries = Object.values(ledger?.days ?? {}).flatMap(day => day.sessions ?? []);
  const [row] = autoShoreSessions(entries);
  if (!row || !liveSession(row, now) || !row.last_catch?.name) return null;
  const { count, rate, items } = beachSummary([row], now);
  return {
    at: Date.parse(row.updated_at || row.started_at) * 1000, scene: 'shore', caught: true,
    name: row.last_catch.name, catches: count, species: items.length, hourly: rate,
    purple: row.purple_catches ?? 0, gold: row.gold_rarity_catches ?? 0,
    radiant: row.radiant_catches ?? 0, discoveries: row.new_catches ?? 0,
    top: items.slice(0, 4),
  };
}
