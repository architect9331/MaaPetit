/** 玩家自愿记的花田实测：那天开了几朵，和当时算的差多少。留在这台设备上，几个账号共用。这里只算，怎么存在 `flowerJournalStore.ts` */
import { validSnapshot, type GardenSnapshot } from '@/catalog/flowerGarden';
import { isBreedingModel, QUALITY_GRADE_NAMES, type BreedingModel } from '@/catalog/flowerYield';

export interface Observation {
  id: string;
  day: string;
  version: string;
  weather: string;
  stage: string;
  watered: boolean;
  guest: number;
  npc: number;
  rate: number;
  /** 当时按哪个杂交模型算的；以前记的没有写，不知道 */
  model?: BreedingModel;
  garden: GardenSnapshot;
  predicted: number;
  /** 每种品质开了几朵，照 `QUALITY_GRADE_NAMES` 的顺序；null 是那天没数成 */
  actual: number[] | null;
  byproducts: number;
  /** 别的花田可能串了过来 */
  interference: boolean;
}

/** 存着的一条；读不出来是 null。`id` 可能还没有：以前存的不带 */
export function readObservation(stored: unknown): (Omit<Observation, 'id'> & { id?: unknown }) | null {
  const row = stored as Observation;
  const whole = row && validSnapshot(row.garden) &&
    [row.day, row.version, row.weather, row.stage].every(v => typeof v === 'string') &&
    [row.predicted, row.rate, row.guest, row.npc, row.byproducts].every(Number.isFinite) &&
    (row.actual === null || (Array.isArray(row.actual) && row.actual.length === 4 &&
      row.actual.every(n => Number.isInteger(n) && n >= 0)));
  return whole ? { ...row, model: isBreedingModel(row.model) ? row.model : undefined } : null;
}

/** 没数成的和可能串了的不算在内。算得准不准分模型看，不知道按哪个模型算的只计株数 */
export function summarizeJournal(rows: readonly Observation[]) {
  const groups = new Map<string, { garden: GardenSnapshot; model: BreedingModel; n: number; delta: number }>();
  const totals = QUALITY_GRADE_NAMES.map(() => 0);
  const days = new Map<string, number>();
  for (const { day, actual, garden, predicted, interference, model } of rows) {
    if (!actual || interference) continue;
    const count = actual.reduce((a, b) => a + b, 0);
    actual.forEach((n, i) => { totals[i] += n; });
    days.set(day, (days.get(day) ?? 0) + count);
    if (!model) continue;
    const key = JSON.stringify([model, garden]);
    const group = groups.get(key) ?? { garden, model, n: 0, delta: 0 };
    group.n++;
    group.delta += count - predicted;
    groups.set(key, group);
  }
  return { totals, days: [...days].sort(([a], [b]) => a.localeCompare(b)), groups: [...groups.values()] };
}
