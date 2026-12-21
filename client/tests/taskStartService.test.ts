import { afterEach, describe, expect, it, vi } from 'vitest';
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

  it('preflights only the host selection, including controller overrides, without changing the tab', async () => {
    const selectedTasks = [
      task('a', 'claim_mail'),
      task('b', '__MXU_KILLPROC__'),
      task('c', '__MXU_SLEEP__', false),
    ];
    const target = { ...instance, selectedTasks };
    const handler = vi.fn().mockResolvedValue({ status: 'started' });
    const pending = vi.fn();
    taskStartService.setRequestHandler(handler);
    const start = () => taskStartService.startDesktopStartup(
      [{ ...instance, id: 'other' }, target],
      { instanceId: instance.id, selected: [['a', 'claim_mail'], ['c', '__MXU_SLEEP__']] },
      pending,
    );
    await expect(start()).resolves.toEqual({ status: 'started' });
    expect(handler).toHaveBeenCalledExactlyOnceWith(
      { ...instance, selectedTasks: [selectedTasks[0], task('c', '__MXU_SLEEP__')] },
      { desktopStartup: true },
    );
    expect(pending.mock.calls).toEqual([[true], [false]]);
    expect(selectedTasks.map(t => t.enabled)).toEqual([true, true, false]);
  });

  it('never falls back to another tab or substituted task when the startup selection changes', async () => {
    const handler = vi.fn();
    const pending = vi.fn();
    taskStartService.setRequestHandler(handler);
    const launch = { instanceId: instance.id, selected: [['b', '__MXU_SLEEP__']] as [string, string][] };
    for (const current of [
      { ...instance, id: 'other', selectedTasks: [task('b', '__MXU_SLEEP__')] },
      { ...instance, selectedTasks: [task('b', '__MXU_KILLPROC__')] },
      { ...instance, selectedTasks: [task('c', '__MXU_SLEEP__')] },
    ]) {
      await expect(taskStartService.startDesktopStartup([current], launch, pending)).resolves.toEqual({
        status: 'failed', reason: 'missing',
      });
    }
    expect(handler).not.toHaveBeenCalled();
    expect(pending).not.toHaveBeenCalled();
  });

  it('releases the auto-update guard even if a desktop handler throws', async () => {
    const pending = vi.fn();
    taskStartService.setRequestHandler(async () => { throw new Error('preflight'); });
    const target = { ...instance, selectedTasks: [task('b', '__MXU_NOTIFY__')] };
    await expect(taskStartService.startDesktopStartup([target], {
      instanceId: instance.id, selected: [['b', '__MXU_NOTIFY__']],
    }, pending)).rejects.toThrow('preflight');
    expect(pending.mock.calls).toEqual([[true], [false]]);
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
