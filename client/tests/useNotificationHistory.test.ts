import { afterEach, expect, it, vi } from 'vitest';
import { ApiGetError, apiGet } from '@/utils/hostClient';
import { useNotificationHistory } from '@/features/settings/notification/useNotificationHistory';

const harness = vi.hoisted(() => ({
  cleanup: undefined as (() => void) | undefined,
  value: undefined as unknown,
  query: vi.fn(),
  connection: (_connected: boolean) => {},
}));
vi.mock('react', () => ({
  useEffect: (setup: () => () => void) => { harness.cleanup = setup(); },
  useState: (initial: unknown) => {
    harness.value = initial;
    return [initial, (value: unknown) => {
      harness.value = typeof value === 'function' ? value(harness.value) : value;
    }];
  },
}));
vi.mock('@/utils/hostClient', async (original) => ({ ...await original<object>(), query: harness.query }));
vi.mock('@/services/wsService', () => ({ onConnectionStatus: (callback: (connected: boolean) => void) => {
  harness.connection = callback;
  return () => {};
} }));

function setup(visibilityState = 'visible') {
  const page = new EventTarget();
  vi.stubGlobal('window', Object.assign(page, { setInterval: vi.fn(), clearInterval: vi.fn() }));
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState }));
  useNotificationHistory();
  return page;
}

async function flush() {
  await Promise.resolve();
  await Promise.resolve();
}

afterEach(() => {
  harness.cleanup?.();
  harness.cleanup = undefined;
  harness.query.mockReset();
  vi.unstubAllGlobals();
});

it.each(['API GET /notifications/history failed (404)', 'Command notification_delivery_history not found'])(
  'falls back for an older host: %s', async error => {
    harness.query.mockRejectedValueOnce(error);
    setup();
    await flush();
    expect(harness.value).toEqual({ status: 'legacy' });
  },
);

it('keeps the newest snapshot on a late reply and a temporary error, then clears it on authorization loss', async () => {
  let finishOld!: (value: unknown) => void;
  const snapshot = { automatic: [], tests: [] };
  harness.query
    .mockReturnValueOnce(new Promise(resolve => { finishOld = resolve; }))
    .mockResolvedValueOnce(snapshot)
    .mockRejectedValueOnce(new Error('connection interrupted'))
    .mockRejectedValueOnce(new Error('API GET /notifications/history failed (401)'));
  const page = setup();
  page.dispatchEvent(new Event('focus'));
  await flush();
  finishOld({ automatic: [{}], tests: [] });
  await flush();
  expect(harness.value).toEqual({ status: 'ready', snapshot });
  page.dispatchEvent(new Event('focus'));
  await flush();
  expect(harness.value).toEqual({ status: 'stale', snapshot });
  page.dispatchEvent(new Event('focus'));
  await flush();
  expect(harness.value).toEqual({ status: 'unavailable' });
});

it('does not query while the page is hidden', () => {
  const page = setup('hidden');
  page.dispatchEvent(new Event('focus'));
  expect(harness.query).not.toHaveBeenCalled();
});

it.each([
  [401, 'unavailable'], [403, 'unavailable'], [404, 'legacy'], [500, 'stale'],
] as const)('uses HTTP %i even when the error message suggests another status', async (status, expected) => {
  const snapshot = { automatic: [], tests: [] };
  harness.query.mockResolvedValueOnce(snapshot)
    .mockRejectedValueOnce(new ApiGetError(status, 'Command notification_delivery_history not found'));
  const page = setup();
  await flush();
  page.dispatchEvent(new Event('focus'));
  await flush();
  expect(harness.value).toEqual(expected === 'stale' ? { status: expected, snapshot } : { status: expected });
});

it('reports authorization loss without waiting for the response body', async () => {
  const text = vi.fn();
  vi.stubGlobal('window', { location: { host: 'localhost' } });
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
    status: 403, ok: false, text,
  }));
  await expect(apiGet('/notifications/history')).rejects.toMatchObject({ status: 403 });
  expect(text).not.toHaveBeenCalled();
});

it('marks cached history offline and ignores a response from before reconnect', async () => {
  const first = { automatic: [], tests: [] };
  const latest = { automatic: [], tests: [{}] };
  let finish!: (value: unknown) => void;
  harness.query.mockResolvedValueOnce(first)
    .mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce(latest);
  const page = setup();
  await flush();
  page.dispatchEvent(new Event('focus'));
  harness.connection(false);
  expect(harness.value).toEqual({ status: 'stale', snapshot: first });
  harness.connection(true);
  await flush();
  finish(first);
  await flush();
  expect(harness.value).toEqual({ status: 'ready', snapshot: latest });
});
