import { describe, expect, it } from 'vitest';
import { prioritizeCastAimCalibrationTasks } from '@/utils/taskRunFilter';

describe('prioritizeCastAimCalibrationTasks', () => {
  it('orders cache clear, calibration, then fishing regardless of selection order', () => {
    const tasks = [
      { taskName: 'fishing_coastal' },
      { taskName: 'cast_aim_calibration_pond' },
      { taskName: 'other_task' },
      { taskName: 'cast_aim_calibration_coastal' },
      { taskName: 'clear_cast_aim_cache' },
    ];

    expect(prioritizeCastAimCalibrationTasks(tasks).map((task) => task.taskName)).toEqual([
      'clear_cast_aim_cache',
      'cast_aim_calibration_pond',
      'cast_aim_calibration_coastal',
      'fishing_coastal',
      'other_task',
    ]);
  });

  it('leaves unrelated tasks in their original order', () => {
    const tasks = [
      { taskName: 'first' },
      { taskName: 'second' },
      { taskName: 'third' },
    ];
    expect(prioritizeCastAimCalibrationTasks(tasks).map((task) => task.taskName)).toEqual([
      'first',
      'second',
      'third',
    ]);
  });
});
