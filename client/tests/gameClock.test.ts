import { describe, expect, it } from 'vitest';
import { cropPricesSince, GAME_SERVERS, gameDayStart, nextCropPrices, nextGameDay, partOfDay, petitServerDayKey, toServerDate } from '@/catalog/gameClock';

/** 12:00 on the clock of each server on one day, by the clock of the world */
const NOON = {
  cn: '2026-12-08T04:00:00Z', asia: '2026-12-08T04:00:00Z', cht: '2026-12-08T04:00:00Z', eu: '2026-12-08T11:00:00Z', us: '2026-12-08T17:00:00Z',
} as const;

describe.each(GAME_SERVERS)('the clock of %s', (server) => {
  /** So many hours after that noon, and a moment more or less */
  const at = (hours: number, ms = 0) => Date.parse(NOON[server]) + hours * 3_600_000 + ms;

  it('begins a day at 06:00, and not with the date', () => {
    expect(toServerDate(at(0), server).toISOString()).toBe('2026-12-08T12:00:00.000Z');
    for (const [now, day, began] of [[at(0), '2026-12-08', at(-6)], [at(-6), '2026-12-08', at(-6)], [at(-6, -1), '2026-12-07', at(-30)], [at(13), '2026-12-08', at(-6)], [at(18), '2026-12-09', at(18)]] as const) {
      expect(petitServerDayKey(now, server)).toBe(day);
      expect(gameDayStart(now, server)).toBe(began);
      expect(nextGameDay(now, server)).toBe(began + 86_400_000);
    }
  });

  it('changes the crop prices at 12:00 and 20:00, and keeps those of the evening over the night', () => {
    for (const [now, since, next, part] of [
      [at(0), at(0), at(8), 'midday'], [at(8, -1), at(0), at(8), 'midday'], [at(8), at(8), at(24), 'evening'], [at(17), at(8), at(24), 'evening'],
      [at(18), at(8), at(24), 'morning'], [at(0, -1), at(-16), at(0), 'morning'],
    ] as const) {
      expect([cropPricesSince(now, server), nextCropPrices(now, server), partOfDay(now, server)]).toEqual([since, next, part]);
    }
  });
});
