import { reportLanguage } from '@/services/reportPreview';
import { command } from '@/services/hostClient';
import { currentWeixin, trackWeixinDelivery } from '@/utils/weixinSession';
import { useAppStore } from '@/stores/appStore';
import type { ExternalNotificationConfig } from '@/types/config';
import { duplicateChannelIds } from '@/notifications/channel';
import { withFieldDefaults } from '@/utils/notificationConfig';
import { loggers } from '@/utils/logger';
import { receiptFor, type ChannelReply } from '@/notifications/receipts';
import { channelKey } from '@/notifications/delivery';
import { isChannelLocked } from '@/utils/lockedSecrets';

export function testExternalNotification(config: ExternalNotificationConfig, locale?: string) {
  const state = useAppStore.getState();
  const idx = state.externalNotification?.configs?.indexOf(config) ?? -1;
  // A click queued before a draft replacement must not start a test of the old object.
  if ((state.externalNotification && idx < 0) ||
      duplicateChannelIds(state.externalNotification?.configs ?? []).has(config.id) ||
      isChannelLocked(state.lockedSecrets, config.id, idx >= 0 ? idx : undefined)) {
    return Promise.resolve();
  }
  return testChannel(withFieldDefaults(config), locale);
}

export function testWeixinNotification(id: string, locale?: string) {
  const config = currentWeixin();
  if (config?.id === id) return testChannel(config, locale);
}

const TEST_CLICK_WINDOW_MS = 750;

async function testChannel(config: { id: string; type: string }, locale?: string) {
  const attempt = useAppStore.getState().notificationDeliveryHistory.manual.get(channelKey(config));
  if (attempt && (!attempt.result || performance.now() - attempt.started < TEST_CLICK_WINDOW_MS)) return;
  const target = { id: config.id, type: config.type };
  const handleWeixinResult = trackWeixinDelivery();
  const generation = useAppStore.getState().beginNotificationDispatch([target], 'test');
  let reply: ChannelReply | null;
  try {
    reply = await command<ChannelReply>(
      'test_external_notification_v2', '/notifications/test', { config, locale: reportLanguage(locale) },
    );
  } catch {
    // A lost reply cannot tell us whether the host already sent the test.
    reply = null;
  }
  const result = receiptFor(target, reply);
  const state = useAppStore.getState();
  if (state.notificationDeliveryHistory.manual.get(channelKey(target))?.generation === generation) {
    handleWeixinResult(result);
  }
  if (!result.success && !(result.type === 'clawbotLive' && result.safeErrorCode === 'weixin_candidate')) {
    // Keep the existing diagnostic counters without exposing IDs or raw host strings.
    const counts = { accepted: 0, failed: 0, partial: 0, unknown: 0, not_attempted: 0 };
    counts[result.status] = 1;
    loggers.app.warn('notification_batch', counts);
  }
  state.finishNotificationDispatch(generation, [result], 'test');
  return result.success;
}
