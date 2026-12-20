import { invoke } from '@tauri-apps/api/core';
import { useAppStore } from '@/stores/appStore';
import type { ChannelDeliveryResult } from '@/stores/types';
import { normalizeDeliveryResult } from '@/utils/notificationDeliveryHistory';
import { handleWeixinResult } from '@/utils/weixinSession';

interface SubscriptionNotification {
  token: string;
  requestId?: string;
  recipients: { id: string; type: string }[];
}

export async function beginSubscriptionNotification(kind: 'shopping' | 'vegetablePrice' | 'starOrder') {
  const plan = await invoke<SubscriptionNotification | null>('begin_subscription_notification', { kind });
  if (!plan) return null;
  const { token, recipients } = plan;
  const requestId = plan.requestId ?? crypto.randomUUID();
  return {
    requestId,
    async submit(title: string, body: string) {
      const state = useAppStore.getState();
      const generation = plan.requestId ? null : state.beginNotificationDispatch(recipients.map(({ id }) => id), 'run');
      let results: ChannelDeliveryResult[];
      try {
        results = (await invoke<ChannelDeliveryResult[]>('submit_subscription_notification', { token, title, body }))
          .map(normalizeDeliveryResult);
      } catch {
        // The host may already have sent the batch when the IPC reply was lost.
        results = recipients.map(({ id, type }) => normalizeDeliveryResult({ id, type, success: false }));
      }
      const receipts = recipients.map(({ id, type }): ChannelDeliveryResult => {
        const matches = (candidate: { id: string; type: string }) => candidate.id === id && candidate.type === type;
        const replies = results.filter(matches);
        // Older hosts may alias two destinations. Never guess by response order.
        if (replies.length > 1 || recipients.filter(matches).length > 1) {
          return normalizeDeliveryResult({ id, type, success: false });
        }
        return replies[0] ?? {
          id, type, success: false, status: 'not_attempted', error: null,
          phase: 'validation', acceptedSegments: 0, totalSegments: null,
          currentSegment: { index: null, state: 'not_started' }, safeErrorCode: null,
        };
      });
      receipts.forEach(handleWeixinResult);
      if (generation !== null) state.finishNotificationDispatch(generation, receipts, 'run');
      const outcome = receipts.some(result => result.success) ? 'accepted'
        : receipts.some(result => result.status === 'unknown' || result.status === 'partial') ? 'unconfirmed'
        : 'notAccepted';
      return { requestId, receipts, outcome } as const;
    },
    cancel() {
      return invoke<void>('cancel_subscription_notification', { token });
    },
  };
}
