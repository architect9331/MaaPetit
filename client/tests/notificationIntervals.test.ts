import { expect, it } from 'vitest';
import { taskInterval, taskProgressSpec } from '@/notifications/taskInterval';
import cases from './notificationIntervals.json';

it.each(cases)('$taskName interval $minutes', ({ taskName, prefix, minutes, expected }) => {
  const spec = taskProgressSpec(taskName)!;
  const options = {
    [prefix + '_IntervalNotify']: { type: 'switch', value: true },
    ...(minutes === undefined ? {} : {
      [prefix + '_IntervalMinutes']: { type: 'input', values: { minutes } },
    }),
  };
  expect(taskInterval(options, spec)).toBe(expected ?? 'invalid');
});
