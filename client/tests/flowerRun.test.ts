import { useAppStore } from '@/stores/appStore';
import { FLOWER_INSTANCE_ID, startFlowerRun, trackFlowerProgress, useFlowerRun } from '@/flows/flowerRun';
import { notifyToast } from '@/utils/notifyToast';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock('@/runs/workbenchTask', () => ({ runWorkbenchTask: host.run }));
vi.mock('@/utils/notifyToast', () => ({ notifyToast: vi.fn() }));

describe('the run that counting and placing share', () => {
  it('has one of them at a time, and is over also when the task could not even begin', async () => {
    let end!: () => void;
    host.run.mockImplementationOnce(() => new Promise<void>((done) => { end = done; }));
    const first = startFlowerRun('scan', { mode: 'scan' });
    await vi.waitFor(() => expect(host.run).toHaveBeenCalledOnce());
    await startFlowerRun('place', { mode: 'place' });
    expect(host.run).toHaveBeenCalledOnce();
    end();
    await first;
    host.run.mockRejectedValueOnce(new Error('not loaded'));
    await startFlowerRun('place', { mode: 'place' });
    expect(notifyToast).toHaveBeenCalledExactlyOnceWith('error', 'not loaded');
    expect(useFlowerRun.getState().active).toBeNull();
  });
});

describe('flower placement progress', () => {
  const { instanceLogs, activeInstanceId } = useAppStore.getState();
  beforeEach(() => {
    useAppStore.setState({ instanceLogs: {}, activeInstanceId: 'tab' });
  });
  afterEach(() => {
    vi.useRealTimers();
    useAppStore.setState({ instanceLogs, activeInstanceId });
  });

  const log = (id: string, message: string) => ({ id, message, timestamp: new Date(), type: 'focus' as const });
  const reason = '已停止。缺少白百合。';
  const stop = log('stop', '【自动摆阵】' + reason);
  const failed = log('failed', 'Tasker.Task.Failed');

  it.each([FLOWER_INSTANCE_ID, 'tab'])('retains stop details from %s across log rollover and batched failures', async id => {
    const previous = log('last', '【自动摆阵】上一轮');
    useAppStore.setState({ instanceLogs: { [id]: [stop, previous] } });
    const show = vi.fn();
    const tracker = trackFlowerProgress(show);
    useAppStore.setState({ instanceLogs: { [id]: [previous, stop, failed] } });
    useAppStore.setState({ instanceLogs: { [id]: [failed, log('late', '【自动摆阵】检查库存')] } });
    expect(await tracker.failureDetail()).toBe(reason);
    expect(show).toHaveBeenCalledExactlyOnceWith(reason);
    tracker.unsubscribe();
  });

  it('waits for the asynchronous reason after the task has failed', async () => {
    const show = vi.fn();
    const tracker = trackFlowerProgress(show);
    useAppStore.setState({ instanceLogs: { tab: [log('progress', '【自动摆阵】检查库存'), failed] } });
    expect(show).toHaveBeenCalledWith('检查库存');
    const detail = tracker.failureDetail();
    await Promise.resolve();
    useAppStore.setState({ instanceLogs: { tab: [failed, stop] } });
    expect(await detail).toBe(reason);
    tracker.unsubscribe();
  });

  it('falls back without using historical logs or messages from another tab', async () => {
    vi.useFakeTimers();
    useAppStore.setState({ instanceLogs: { tab: [stop] } });
    const show = vi.fn();
    const tracker = trackFlowerProgress(show);
    useAppStore.setState({ instanceLogs: { tab: [stop, failed], other: [stop] } });
    const detail = tracker.failureDetail();
    await vi.advanceTimersByTimeAsync(500);
    expect(await detail).toBe('');
    expect(show).not.toHaveBeenCalled();
    tracker.unsubscribe();
  });
});
