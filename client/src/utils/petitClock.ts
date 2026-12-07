import i18n from '@/i18n';

const PETIT_SERVER_OFFSET_MS = 8 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
export const PETIT_DAILY_RESET_HOUR = 6;
export const PETIT_CROP_PRICE_HOURS = [12, 20] as const;

export function gameDay(now = Date.now()): Date {
  // 《星布谷地》 daily server reset is 06:00 local server time (UTC+8).
  return new Date(now + PETIT_SERVER_OFFSET_MS - PETIT_DAILY_RESET_HOUR * HOUR_MS);
}

export function petitServerDayKey(now = Date.now()): string {
  return gameDay(now).toISOString().slice(0, 10);
}

/** 用 UTC 方法操作已平移到游戏服务器时区的时钟。 */
function serverTimeUntilHour(now: number, hour: number): number {
  const serverNow = now + PETIT_SERVER_OFFSET_MS;
  const next = new Date(serverNow);
  next.setUTCHours(hour, 0, 0, 0);
  if (next.getTime() <= serverNow) next.setUTCDate(next.getUTCDate() + 1);
  return next.getTime() - serverNow;
}

export function formatCountdownMs(ms: number): string {
  const totalMinutes = Math.max(0, Math.ceil(ms / 60000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return hours > 0
    ? i18n.t('quickAssist.countdownHM', { hours, minutes: String(minutes).padStart(2, '0') })
    : i18n.t('quickAssist.countdownM', { minutes });
}

export function nextDailyResetCountdown(now = Date.now()): string {
  return formatCountdownMs(serverTimeUntilHour(now, PETIT_DAILY_RESET_HOUR));
}

export function cropMarketWindowInfo(now = Date.now()): {
  label: string;
  nextLabel: string;
  countdown: string;
} {
  const hour = new Date(now + PETIT_SERVER_OFFSET_MS).getUTCHours();
  const [midday, evening] = PETIT_CROP_PRICE_HOURS;
  if (hour >= evening || hour < PETIT_DAILY_RESET_HOUR) {
    return {
      label: i18n.t('quickAssist.marketEvening'),
      nextLabel: i18n.t('quickAssist.marketNextMorning'),
      countdown: nextDailyResetCountdown(now),
    };
  }
  if (hour >= midday) {
    return {
      label: i18n.t('quickAssist.marketMidday'),
      nextLabel: i18n.t('quickAssist.marketNextEvening'),
      countdown: formatCountdownMs(serverTimeUntilHour(now, evening)),
    };
  }
  return {
    label: i18n.t('quickAssist.marketMorning'),
    nextLabel: i18n.t('quickAssist.marketNextMidday'),
    countdown: formatCountdownMs(serverTimeUntilHour(now, midday)),
  };
}
