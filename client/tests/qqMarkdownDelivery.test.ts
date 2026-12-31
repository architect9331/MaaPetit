import { expect, it, vi } from 'vitest';
import { testExternalNotification, testWeixinNotification } from '@/services/sendExternalNotification';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@/utils/paths', async (original) => ({
  ...await original<typeof import('@/utils/paths')>(),
  isTauri: () => true,
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('@/stores/appStore', async () => {
  const { beginDelivery, finishDelivery } = await import('@/utils/notificationDeliveryHistory');
  let history: import('@/stores/types').DeliveryHistory = { generation: 0, manual: new Map(), latest: null };
  return { useAppStore: { getState: () => ({
    notificationDeliveryHistory: history,
    beginNotificationDispatch: (targets: Parameters<typeof beginDelivery>[1], source: Parameters<typeof beginDelivery>[2]) => {
      history = beginDelivery(history, targets, source);
      return history.generation;
    },
    finishNotificationDispatch: (generation: number, results: Parameters<typeof finishDelivery>[2], source: Parameters<typeof finishDelivery>[3]) => {
      history = finishDelivery(history, generation, results, source, generation);
    },
  }) } };
});

const qq = { id: 'q', type: 'qqBot', appId: 'a', appSecret: 's', userOpenid: 'o', format: 'markdown' } as const;

it('uses the selected format once without a legacy probe on lost IPC response', async () => {
  invoke.mockRejectedValueOnce(new Error('lost'));
  await Promise.all([testExternalNotification(qq, 'zh-CN'), testExternalNotification(qq, 'zh-CN')]);
  expect(invoke).toHaveBeenCalledExactlyOnceWith('test_external_notification_v2', { config: qq, locale: 'zh-CN' });
});

it.each([
  ['zh-Hant', 'zh-CN'],
  ['ja-JP', 'en-US'],
  ['unsupported', 'en-US'],
])('uses the report template language for a fixed manual test (%s)', async (language, locale) => {
  const config = { ...qq, id: language };
  invoke.mockClear().mockResolvedValueOnce({ id: config.id, type: config.type, success: true });
  await testExternalNotification(config, language);
  expect(invoke).toHaveBeenCalledExactlyOnceWith('test_external_notification_v2', { config, locale });
});

it('strips automatic delivery fields from manual tests', async () => {
  const plain = { ...qq, id: 'plain-test', format: 'plain' } as const;
  const hook = { id: 'hook', type: 'customWebhook', url: 'https://example.org', headers: '', body: '' } as const;
  const invalidHook = { ...hook, format: 123, qqMarkdown: false };
  const invalidPlain = { ...plain, qqMarkdown: false };
  invoke.mockClear().mockResolvedValueOnce({ id: hook.id, type: hook.type, success: true });
  await testExternalNotification(invalidHook, 'zh-CN');
  expect(invoke).toHaveBeenCalledExactlyOnceWith('test_external_notification_v2', { config: hook, locale: 'zh-CN' });
  invoke.mockClear().mockResolvedValueOnce({ id: plain.id, type: plain.type, success: true });
  await testExternalNotification(invalidPlain, 'zh-CN');
  expect(invoke).toHaveBeenCalledExactlyOnceWith('test_external_notification_v2', { config: plain, locale: 'zh-CN' });
});

it('tests a disabled QQ channel using the manual command', async () => {
  const disabled = { ...qq, id: 'disabled', enabled: false } as const;
  invoke.mockClear();
  invoke.mockResolvedValueOnce({ id: disabled.id, type: disabled.type, success: true });
  await testExternalNotification(disabled, 'zh-CN');
  expect(invoke).toHaveBeenCalledExactlyOnceWith('test_external_notification_v2', {
    config: disabled, locale: 'zh-CN',
  });
});

it('deduplicates manual Weixin tests across views and ignores stale handles', async () => {
  const { setWeixinSession } = await import('@/utils/weixinSession');
  try {
    setWeixinSession('current', false);
    invoke.mockClear().mockResolvedValueOnce({ id: 'current', type: 'clawbotLive', success: false, status: 'unknown', safeErrorCode: 'weixin_candidate' });
    await Promise.all(['previous', 'current', 'current'].map(id => testWeixinNotification(id, 'zh-CN')));
    expect(invoke).toHaveBeenCalledExactlyOnceWith('test_external_notification_v2', {
      config: { id: 'current', type: 'clawbotLive' }, locale: 'zh-CN',
    });
  } finally {
    setWeixinSession('');
    vi.unstubAllEnvs();
  }
});

it.each(['accepted', 'failed'] as const)('ignores a second click after a fast %s receipt', async (status) => {
  vi.useFakeTimers({ toFake: ['performance'] });
  try {
    const first = { id: `fast-${status}`, type: 'customWebhook', url: 'https://example.org/a', headers: '', body: '{}' } as const;
    const other = { ...first, id: `other-${status}`, url: 'https://example.org/b' };
    invoke.mockReset().mockResolvedValue({ id: first.id, type: first.type, status, success: status === 'accepted' });

    await testExternalNotification(first);
    vi.advanceTimersByTime(175);
    await testExternalNotification(first);
    expect(invoke).toHaveBeenCalledTimes(1);

    await testExternalNotification(other);
    expect(invoke).toHaveBeenCalledTimes(2);

    vi.advanceTimersByTime(575);
    await testExternalNotification(first);
    expect(invoke).toHaveBeenCalledTimes(3);
  } finally {
    vi.advanceTimersByTime(750);
    vi.useRealTimers();
  }
});

it.each(['markdown', 'plain'] as const)('tests disabled QQ drafts once in %s format', async format => {
  const config = { ...qq, id: 'draft-' + format, enabled: false, format };
  invoke.mockReset().mockResolvedValueOnce({ id: config.id, type: config.type, success: true });
  await testExternalNotification(config, 'en-US');
  expect(invoke).toHaveBeenCalledExactlyOnceWith('test_external_notification_v2', { config, locale: 'en-US' });
});
