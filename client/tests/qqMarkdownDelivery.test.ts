import { expect, it, vi } from 'vitest';
import { defaultExternalNotificationSettings } from '@/types/config';
import { buildNotificationPreview } from '@/utils/notificationReport';
import { dispatchExternalNotification, testExternalNotification } from '@/utils/sendExternalNotification';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('@/stores/appStore', () => {
  const pendingTests = new Map();
  return { useAppStore: { getState: () => ({
    notificationDeliveryHistory: { pendingTests },
    beginNotificationDispatch: ([id]: string[], source: string) => {
      if (source === 'test') pendingTests.set(id, 1);
      return 1;
    },
    finishNotificationDispatch: () => pendingTests.clear(),
  }) } };
});

const qq = { id: 'q', type: 'qqBot', appId: 'a', appSecret: 's', userOpenid: 'o', format: 'markdown' } as const;

it('uses the selected format once without a legacy probe on lost IPC response', async () => {
  invoke.mockRejectedValueOnce(new Error('lost'));
  await Promise.all([testExternalNotification(qq, 'zh-CN'), testExternalNotification(qq, 'zh-CN')]);
  expect(invoke).toHaveBeenCalledExactlyOnceWith('test_external_notification_v2', { config: qq, locale: 'zh-CN' });
});

it('keeps plain and webhook channels unchanged in a single batch', async () => {
  invoke.mockClear().mockResolvedValueOnce([]);
  const plain = { ...qq, id: 'plain', format: 'plain' } as const;
  const hook = { id: 'hook', type: 'legacyWebhook', url: 'https://example.org' } as const;
  await dispatchExternalNotification([qq, plain, hook], 'title', 'content', 'run', {
    report: buildNotificationPreview(), delivery: defaultExternalNotificationSettings.delivery,
  });
  expect(invoke).toHaveBeenCalledExactlyOnceWith('send_external_notifications_v2', {
    configs: [{ ...qq, qqMarkdown: expect.stringContaining('🎣') }, plain, hook],
    title: 'title', content: 'content',
  });
});
