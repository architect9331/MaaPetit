import { afterEach, describe, expect, it } from 'vitest';
import { taskStartService } from '@/services/taskStartService';
import { filterTasksForRun } from '@/utils/taskRunFilter';
import type { Instance, SelectedTask } from '@/types/interface';

const instance = { id: 'instance-a', name: 'A' } as unknown as Instance;

describe('remote start service', () => {
  afterEach(() => {
    taskStartService.setRequestHandler(null);
  });

  it('waits for the Toolbar handler after switching pages', async () => {
    const pending = taskStartService.startWithPreflight(instance);
    taskStartService.setRequestHandler(async () => ({ status: 'started' }));
    await expect(pending).resolves.toEqual({ status: 'started' });
  });

  it('returns the structured failed reason from the handler', async () => {
    taskStartService.setRequestHandler(async () => ({
      status: 'failed',
      reason: 'permission',
    }));
    await expect(taskStartService.startWithPreflight(instance)).resolves.toEqual({
      status: 'failed',
      reason: 'permission',
    });
  });

  it('forwards the Bot request id to the Toolbar handler', async () => {
    let seen: string | undefined;
    taskStartService.setRequestHandler(async (_instance, options) => {
      seen = options?.requestId;
      return { status: 'started' };
    });
    await expect(
      taskStartService.startWithPreflight(instance, { requestId: 'request-1' }),
    ).resolves.toEqual({ status: 'started' });
    expect(seen).toBe('request-1');
  });
});

const task = (id: string, taskName: string, enabled = true): SelectedTask => ({
  id,
  taskName,
  enabled,
  optionValues: {},
  expanded: false,
});

describe('filterTasksForRun', () => {
  it('preserves the user-specified queue order and filters disabled tasks', () => {
    const tasks = [
      task('one', 'fishing_coastal'),
      task('two', 'fishing_inland_lake', false),
      task('three', 'fishing_bazaar_bridge'),
      task('four', 'tree_chopping', true),
    ];

    expect(filterTasksForRun(tasks).map((item) => item.id)).toEqual([
      'one',
      'three',
      'four',
    ]);
  });

  it('keeps the explicit start anchor and preserves order after it', () => {
    const tasks = [
      task('one', 'fishing_coastal'),
      task('two', 'fishing_inland_lake', false),
      task('three', 'fishing_bazaar_bridge'),
    ];

    expect(
      filterTasksForRun(tasks, { startFromTaskId: 'two' }).map((item) => item.id),
    ).toEqual(['two', 'three']);
  });

  it('returns only the requested single task', () => {
    const tasks = [
      task('one', 'fishing_coastal'),
      task('two', 'fishing_inland_lake'),
    ];

    expect(
      filterTasksForRun(tasks, { singleTaskId: 'two' }).map((item) => item.id),
    ).toEqual(['two']);
  });
});
