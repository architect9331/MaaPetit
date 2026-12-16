import { afterEach, describe, expect, it } from 'vitest';
import { taskStartService } from '@/services/taskStartService';
import type { Instance } from '@/types/interface';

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
});
