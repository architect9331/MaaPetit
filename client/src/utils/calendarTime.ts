export const twoDigits = (n: number) => String(n).padStart(2, '0');

export function dayKey(date: Date) {
  return [date.getFullYear(), twoDigits(date.getMonth() + 1), twoDigits(date.getDate())].join('-');
}

// Use calendar arithmetic at local noon, including across DST and year boundaries.
export function shiftDay(day: string, days: number) {
  const date = new Date(day + 'T12:00');
  date.setDate(date.getDate() + days);
  return dayKey(date);
}

export function monthGrid(month: string) {
  const first = month + '-01';
  const offset = (new Date(first + 'T12:00').getDay() + 6) % 7;
  return Array.from({ length: 42 }, (_, i) => shiftDay(first, i - offset));
}

export function shiftMonth(day: string, months: number) {
  const date = new Date(day + 'T12:00');
  const wanted = date.getDate();
  date.setMonth(date.getMonth() + months + 1, 0);
  date.setDate(Math.min(date.getDate(), wanted));
  return dayKey(date);
}

export function nextMinute(now: number) {
  const date = new Date(now + 60_000);
  return dayKey(date) + 'T' + twoDigits(date.getHours()) + ':' + twoDigits(date.getMinutes());
}

export function validReminder(value: string, now: number) {
  const date = new Date(value);
  return date.getTime() > now && value === dayKey(date) + 'T' + twoDigits(date.getHours()) + ':' + twoDigits(date.getMinutes());
}
