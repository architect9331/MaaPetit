import i18n from '@/i18n';
import { cropMarketWindowInfo, dailyResetDuration, nextDailyResetCountdown, petitServerDayKey } from '@/stores/accountStateStore';
import { describe, expect, it } from 'vitest';
import { monthGrid, nextMinute, shiftDay, shiftMonth, validReminder } from '@/utils/calendarTime';

describe('local reminder calendar', () => {
  it('uses Monday first and includes every day even in six-row months', () => {
    const grid = monthGrid('2026-03');
    expect(grid).toHaveLength(42);
    expect(grid[0]).toBe('2026-02-23');
    expect(grid[41]).toBe('2026-04-05');
    expect(monthGrid('2026-06')[0]).toBe('2026-06-01');
  });

  it('clamps month navigation and moves by calendar days', () => {
    expect(shiftMonth('2024-01-31', 1)).toBe('2024-02-29');
    expect(shiftMonth('2025-03-31', -1)).toBe('2025-02-28');
    expect(shiftDay('2026-12-31', 1)).toBe('2027-01-01');
    expect(shiftDay('2026-03-08', -1)).toBe('2026-03-07');
  });

  it('only accepts existing future local minutes', () => {
    const now = new Date(2026, 11, 31, 23, 59, 30).getTime();
    expect(nextMinute(now)).toBe('2027-01-01T00:00');
    expect(validReminder('2026-12-31T23:59', now)).toBe(false);
    expect(validReminder('2027-01-01T00:00', now)).toBe(true);
    expect(validReminder('2027-02-29T10:00', now)).toBe(false);
    expect(validReminder('', now)).toBe(false);
  });
});

describe('game server clock', () => {
  it.each([
    ['us', '2026-07-01T11:00:00Z'],
    ['eu', '2026-07-01T05:00:00Z'],
    ['asia', '2026-06-30T22:00:00Z'],
    ['cht', '2026-06-30T22:00:00Z'],
    ['cn', '2026-06-30T22:00:00Z'],
  ] as const)('rolls over at 06:00 on %s', (server, instant) => {
    const reset = Date.parse(instant);
    expect(petitServerDayKey(reset - 1, server)).toBe('2026-06-30');
    expect(petitServerDayKey(reset, server)).toBe('2026-07-01');
    expect(dailyResetDuration(reset - 60000, server)).toEqual({ hours: 0, minutes: 1 });
    expect(dailyResetDuration(reset, server)).toEqual({ hours: 24, minutes: 0 });
    expect(dailyResetDuration(reset + 60000, server)).toEqual({ hours: 23, minutes: 59 });
    expect(nextDailyResetCountdown(reset - 60000, server)).toBe(i18n.t('quickAssist.countdownM', { minutes: 1 }));
    expect(nextDailyResetCountdown(reset, server)).toBe(i18n.t('quickAssist.countdownHM', { hours: 24, minutes: '00' }));
    expect(nextDailyResetCountdown(reset + 60000, server)).toBe(i18n.t('quickAssist.countdownHM', { hours: 23, minutes: '59' }));
  });

  it('uses the selected clock for crop price windows', () => {
    const now = Date.parse('2026-12-18T12:00:00Z');
    expect(cropMarketWindowInfo(now, 'us').label).toBe(i18n.t('quickAssist.marketMorning'));
    expect(cropMarketWindowInfo(now, 'eu').label).toBe(i18n.t('quickAssist.marketMidday'));
    expect(cropMarketWindowInfo(now, 'cn').label).toBe(i18n.t('quickAssist.marketEvening'));
  });
});
