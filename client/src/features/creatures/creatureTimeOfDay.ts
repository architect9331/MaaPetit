import { toServerDate, type GameServer } from '@/types/config';

/** Use the same server clock and valid daylight range as the in-game weather clock. */
export function creatureTimeOfDay(ms: number, server: GameServer, hours?: Record<string, string>) {
  function minutes(value?: string) {
    const match = /^([01]?\d|2[0-3])(?::([0-5]\d))?$/.exec(value?.trim() ?? '');
    return match ? Number(match[1]) * 60 + Number(match[2] ?? 0) : NaN;
  }
  const sunrise = minutes(hours?.sunrise);
  const sunset = minutes(hours?.sunset);
  const daylight = sunset - sunrise;
  const valid = daylight >= 6 * 60 && daylight <= 18 * 60;
  const date = toServerDate(ms, server);
  const now = date.getUTCHours() * 60 + date.getUTCMinutes();
  return now >= (valid ? sunrise : 7 * 60) && now < (valid ? sunset : 16 * 60) ? 'day' : 'night';
}
