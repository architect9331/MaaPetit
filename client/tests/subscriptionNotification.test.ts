import { invoke } from '@tauri-apps/api/core';
import { afterEach, expect, it, vi } from 'vitest';
import { beginSubscriptionNotification, createSubscriptionService } from '@/services/subscriptionNotification';
import { automaticWeixin, currentWeixin, setWeixinSession } from '@/utils/weixinSession';

const { begin, finish } = vi.hoisted(() => ({ begin: vi.fn(() => 1), finish: vi.fn() }));
vi.mock('@tauri-apps/api/core', async (importOriginal) => ({
  ...await importOriginal<typeof import('@tauri-apps/api/core')>(),
  invoke: vi.fn(),
}));
vi.mock('@/stores/appStore', () => ({
  useAppStore: {
    getState: () => ({
      beginNotificationDispatch: begin,
      finishNotificationDispatch: finish,
    }),
  },
}));

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
  setWeixinSession('');
});

it.each([
  ['weixin_revoked', 'shopping'],
  ['weixin_changed', 'vegetablePrice'],
  ['weixin_revoked', 'starOrder'],
] as const)('clears the matching WeChat session on %s', async (safeErrorCode, kind) => {
  vi.stubEnv('VITE_CLAWBOT_LAB', '0');
  setWeixinSession('bound', true);
  expect(automaticWeixin()?.id).toBe('bound');

  const recipient = { id: 'bound', type: 'clawbotLive' };
  const receipt = { ...recipient, safeErrorCode, success: false, status: 'failed' };
  vi.mocked(invoke)
    .mockResolvedValueOnce({ token: 'plan', recipients: [recipient] })
    .mockResolvedValueOnce([receipt]);

  const plan = await beginSubscriptionNotification(kind);
  expect(await plan?.submit('title', 'body')).toMatchObject({ outcome: 'notAccepted', receipts: [receipt] });
  expect(currentWeixin()).toBeNull();
  expect(automaticWeixin()).toBeNull();
  expect(finish).toHaveBeenCalledWith(1, [receipt], 'run');
});

it('settles an old plan without suspending a resumed WeChat recipient with the same ID', async () => {
  const recipient = { id: 'bound', type: 'clawbotLive' };
  const receipt = { ...recipient, safeErrorCode: 'weixin_revoked', success: false, status: 'failed' };
  setWeixinSession(recipient.id, true);
  vi.mocked(invoke)
    .mockResolvedValueOnce({ token: 'old', recipients: [recipient] })
    .mockResolvedValueOnce([receipt]);
  const plan = await beginSubscriptionNotification('shopping');
  setWeixinSession(recipient.id, false);
  setWeixinSession(recipient.id, true);
  expect(await plan?.submit('title', 'body')).toMatchObject({ outcome: 'notAccepted', receipts: [receipt] });
  expect(finish).toHaveBeenCalledExactlyOnceWith(1, [receipt], 'run');
  expect(automaticWeixin()).toEqual(recipient);
});

it('keeps recorded outcomes in host history when the plan has a request ID', async () => {
  const recipient = { id: 'test-hook', type: 'customWebhook' };
  const receipt = { ...recipient, success: false, status: 'unknown' };
  vi.mocked(invoke)
    .mockResolvedValueOnce({ token: 'plan', requestId: 'host-request', recipients: [recipient] })
    .mockResolvedValueOnce([receipt]);
  const plan = await beginSubscriptionNotification('shopping');
  expect(await plan?.submit('title', 'body')).toEqual({
    requestId: 'host-request', outcome: 'unconfirmed', receipts: [receipt],
  });
  expect(begin).not.toHaveBeenCalled();
  expect(finish).not.toHaveBeenCalled();
});

it.each([false, true])('settles mixed receipts independently of reply order (reverse %s)', async reverse => {
  const recipients = ['__legacy_channel_idx_0__', '__explicit__:__legacy_channel_idx_0__']
    .map(id => ({ id, type: 'customWebhook' }));
  const replies = recipients.map((r, i) => ({ ...r, success: i === 1, status: i ? 'accepted' : 'failed' }));
  vi.mocked(invoke).mockResolvedValueOnce({ token: 'p', recipients })
    .mockResolvedValueOnce(reverse ? [...replies].reverse() : replies);
  const plan = await beginSubscriptionNotification('shopping');
  expect(await plan?.submit('title', 'body')).toMatchObject({ outcome: 'accepted', receipts: replies });
  expect(finish).toHaveBeenCalledTimes(1);
});

it('leaves ambiguous old-host receipts unconfirmed', async () => {
  const r = { id: '__legacy_channel_idx_0__', type: 'customWebhook' };
  vi.mocked(invoke).mockResolvedValueOnce({ token: 'p', recipients: [r, r] })
    .mockResolvedValueOnce([{ ...r, success: false, status: 'failed' }, { ...r, success: true }]);
  const plan = await beginSubscriptionNotification('shopping');
  expect(await plan?.submit('title', 'body')).toMatchObject({
    outcome: 'unconfirmed', receipts: [{ status: 'unknown' }, { status: 'unknown' }],
  });
});

it('keeps a new host recipient independent of the subscription producer', async () => {
  const recipient = { type: 'fixture', id: 'isolated' };
  const ipc = vi.fn()
    .mockResolvedValueOnce({ token: 'plan', requestId: 'request', recipients: [recipient] })
    .mockResolvedValueOnce([{ ...recipient, success: true }]);
  const plan = await createSubscriptionService(ipc)('shopping');
  expect(await plan?.submit('title', 'message')).toMatchObject({
    requestId: 'request', outcome: 'accepted', receipts: [{ ...recipient, status: 'accepted' }],
  });
  expect(ipc).toHaveBeenLastCalledWith('submit_subscription_notification', {
    token: 'plan', title: 'title', body: 'message',
  });
});

it.each(['shopping', 'vegetablePrice', 'starOrder'] as const)(
  'settles one %s request even if the original WeChat grant was revoked',
  async kind => {
    vi.stubEnv('VITE_CLAWBOT_LAB', '0');
    setWeixinSession('original', true);
    const chat = { id: 'original', type: 'clawbotLive' };
    const hook = { id: 'hook', type: 'customWebhook' };
    const receipts = [
      { ...chat, success: false, status: 'failed', safeErrorCode: 'weixin_revoked' },
      { ...hook, success: true, status: 'accepted' },
    ];
    vi.mocked(invoke).mockResolvedValueOnce({ token: 'old', requestId: 'r', recipients: [chat, hook] })
      .mockResolvedValueOnce(receipts);
    const plan = await beginSubscriptionNotification(kind);
    setWeixinSession('replacement', true);
    expect(await plan?.submit('title', 'line 1\nline 2')).toMatchObject({
      requestId: 'r', outcome: 'accepted', receipts,
    });
    expect(vi.mocked(invoke).mock.calls).toEqual([
      ['begin_subscription_notification', { kind }],
      ['submit_subscription_notification', { token: 'old', title: 'title', body: 'line 1\nline 2' }],
    ]);
    expect(automaticWeixin()?.id).toBe('replacement');
    expect(begin).not.toHaveBeenCalled();
    expect(finish).not.toHaveBeenCalled();
  },
);
