import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQqBinding } from '@/components/settings/notification/qqBinding';

const mock = vi.hoisted(() => ({
  desktop: false, invoke: vi.fn(), post: vi.fn(), update: vi.fn(),
  listeners: new Set<() => void>(),
  configs: [] as { id: string }[], locked: false,
}));
vi.mock('@/utils/paths', () => ({ isTauri: () => mock.desktop }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: mock.invoke }));
vi.mock('@/utils/backendApi', () => ({ apiPost: mock.post }));
vi.mock('@/services/wsService', () => ({}));
vi.mock('@/utils/backendEvent', () => ({}));
vi.mock('@/stores/appStore', () => ({
  useAppStore: {
    getState: () => ({
      externalNotification: { configs: mock.configs },
      lockedSecrets: mock.locked ? [{}] : [],
      updateExternalNotificationConfig: mock.update,
    }),
    subscribe(fn: () => void) {
      mock.listeners.add(fn);
      return () => mock.listeners.delete(fn);
    },
  },
}));

const draft = (id: string) => ({ id, type: 'qqBot' as const, appId: '', appSecret: '', userOpenid: '' });
const a = draft('a'), b = draft('b');
const qr = { sessionId: 'one', qrImage: 'qr', qrUrl: 'url' };
const bound = { state: 'bound', appId: 'app', appSecret: 'fake', userOpenid: 'recipient' };
const tick = () => vi.advanceTimersByTimeAsync(2500);

describe.each(['desktop', 'web'])('%s QQ binding', transport => {
  const desktop = transport === 'desktop';
  const request = desktop ? mock.invoke : mock.post;
  const show = vi.fn();
  const binding = createQqBinding(show, vi.fn());
  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetAllMocks();
    mock.desktop = desktop;
    mock.configs = [a, b];
    mock.locked = false;
  });
  afterEach(() => {
    binding.stop();
    expect(mock.listeners.size).toBe(0);
    vi.useRealTimers();
  });

  it('rejects late creation and only fills the new card once', async () => {
    const first = Promise.withResolvers<typeof qr>();
    request.mockReturnValueOnce(first.promise).mockResolvedValueOnce(qr).mockResolvedValueOnce(bound);
    const late = binding.start(a);
    await binding.start(b);
    first.resolve({ ...qr, sessionId: 'old' });
    await late;
    await tick();
    await tick();
    expect(request).toHaveBeenLastCalledWith(desktop ? 'qq_bind_poll' : '/notifications/qq/poll', { sessionId: 'one' });
    expect(mock.update).toHaveBeenCalledTimes(1);
    expect(mock.update).toHaveBeenCalledWith('b', expect.objectContaining({ appId: 'app' }));
  });

  it.each(['retry', 'delete', 'reorder', 'replace', 'lock', 'unmount'])('drops a late poll after %s', async action => {
    const result = Promise.withResolvers<typeof bound>();
    request.mockResolvedValueOnce(qr).mockReturnValueOnce(result.promise).mockResolvedValueOnce(qr);
    await binding.start(b);
    await tick();
    if (action === 'retry') await binding.start(b);
    if (action === 'delete') mock.configs = [b];
    if (action === 'reorder') mock.configs = [b, a];
    if (action === 'replace') mock.configs = [a, draft('b')];
    if (action === 'lock') mock.locked = true;
    if (action === 'unmount') binding.stop();
    mock.listeners.forEach(fn => fn());
    result.resolve(bound);
    await result.promise;
    expect(mock.update).not.toHaveBeenCalled();
  });

  it('cancels a pending start on collapse', async () => {
    request.mockResolvedValueOnce(qr);
    const pending = binding.start(a);
    binding.stop('a');
    await pending;
    await tick();
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('stops after persistent transport failures', async () => {
    request.mockResolvedValueOnce(qr).mockRejectedValue(new Error('403'));
    await binding.start(a);
    await vi.advanceTimersByTimeAsync(15000);
    expect(request).toHaveBeenCalledTimes(4);
    expect(show).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'error' }));
  });
});
