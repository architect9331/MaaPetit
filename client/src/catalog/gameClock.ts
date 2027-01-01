/**
 * The clock of the game. Each server goes by one of its own, without summer time: a day begins there at 06:00, and the crop prices
 * change at 12:00 and 20:00. Which day it is in the game, when it began, and when the next day or the next prices come is asked here,
 * whatever it is wanted for: the computer shows another date for some hours of every night, and for longer in another time zone.
 */
export const GAME_SERVERS = ['cn', 'asia', 'us', 'eu', 'cht'] as const;
export type GameServer = typeof GAME_SERVERS[number];

export function parseGameServer(value: unknown): GameServer | undefined {
  return GAME_SERVERS.find((server) => server === value);
}

/** Fixed offsets from the in-game Weather Clock, independent of the summer time of the host */
export const SERVER_UTC_HOURS: Record<GameServer, number> = {
  cn: 8, asia: 8, us: -5, eu: 1, cht: 8,
};

/** At this hour a day of the game begins */
export const PETIT_DAILY_RESET_HOUR = 6;
/** At these the crop prices change */
const CROP_PRICE_HOURS = [12, 20] as const;

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** What the clock of the server shows: read it with the UTC accessors of this date */
export function toServerDate(ms: number, server: GameServer = 'cn'): Date {
  return new Date(ms + SERVER_UTC_HOURS[server] * HOUR_MS);
}

/** The day of the game that it is, as a date to read with the UTC accessors */
export function gameDay(now = Date.now(), server: GameServer = 'cn'): Date {
  return new Date(now + (SERVER_UTC_HOURS[server] - PETIT_DAILY_RESET_HOUR) * HOUR_MS);
}

/** The same as a text, 2026-12-27: what is kept for a day is kept under this */
export function petitServerDayKey(now = Date.now(), server: GameServer = 'cn'): string {
  return gameDay(now, server).toISOString().slice(0, 10);
}

/** How long until the clock of the server shows this hour the next time, in ms; a whole day when it has just struck */
function timeUntilHour(hour: number, now: number, server: GameServer): number {
  const shown = toServerDate(now, server);
  const next = new Date(shown).setUTCHours(hour, 0, 0, 0) - shown.getTime();
  return next > 0 ? next : next + DAY_MS;
}

/** When the next day of the game begins, in ms like `now` */
export function nextGameDay(now = Date.now(), server: GameServer = 'cn'): number {
  return now + timeUntilHour(PETIT_DAILY_RESET_HOUR, now, server);
}

/** When the day of the game that it is began */
export function gameDayStart(now = Date.now(), server: GameServer = 'cn'): number {
  return nextGameDay(now, server) - DAY_MS;
}

/** When the crop prices change next */
export function nextCropPrices(now = Date.now(), server: GameServer = 'cn'): number {
  return now + Math.min(...CROP_PRICE_HOURS.map((hour) => timeUntilHour(hour, now, server)));
}

/** Since when the crop prices are what they are */
export function cropPricesSince(now = Date.now(), server: GameServer = 'cn'): number {
  return now + Math.max(...CROP_PRICE_HOURS.map((hour) => timeUntilHour(hour, now, server))) - DAY_MS;
}

/** Which of its three parts the day of the game is in: the crop prices change at the end of the first and of the second */
export function partOfDay(now = Date.now(), server: GameServer = 'cn'): 'morning' | 'midday' | 'evening' {
  const [midday, evening] = CROP_PRICE_HOURS;
  const hour = toServerDate(now, server).getUTCHours();
  if (hour >= evening || hour < PETIT_DAILY_RESET_HOUR) return 'evening';
  return hour >= midday ? 'midday' : 'morning';
}
