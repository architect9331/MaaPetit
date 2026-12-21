import { invoke } from '@tauri-apps/api/core';
import { useAppStore } from '@/stores/appStore';
import type { ChannelDeliveryResult } from '@/notifications/delivery';
import { normalizeDeliveryResult, settleSubscription } from '@/notifications/receipts';
import { trackWeixinDelivery } from '@/utils/weixinSession';

interface SubscriptionNotification {
  token: string;
  requestId?: string;
  recipients: { id: string; type: string }[];
}

export function createSubscriptionService(ipc: typeof invoke) {
  return async function begin(kind: 'shopping' | 'vegetablePrice' | 'starOrder') {
    const handleWeixinResult = trackWeixinDelivery();
    const plan = await ipc<SubscriptionNotification | null>('begin_subscription_notification', { kind });
    if (!plan) return null;
    const { token, recipients } = plan;
    const requestId = plan.requestId ?? crypto.randomUUID();
    return {
      requestId,
      async submit(title: string, body: string) {
        const state = useAppStore.getState();
        const generation = plan.requestId ? null : state.beginNotificationDispatch(recipients, 'run');
        let results: ChannelDeliveryResult[] | null;
        try {
          results = (await ipc<ChannelDeliveryResult[]>('submit_subscription_notification', { token, title, body }))
            .map(normalizeDeliveryResult);
        } catch {
          // The host may already have sent the batch when the IPC reply was lost.
          results = null;
        }
        const { receipts, outcome } = settleSubscription(recipients, results);
        receipts.forEach(handleWeixinResult);
        if (generation !== null) state.finishNotificationDispatch(generation, receipts, 'run');
        return { requestId, receipts, outcome } as const;
      },
      cancel() {
        return ipc<void>('cancel_subscription_notification', { token });
      },
    };
  };
}

export const beginSubscriptionNotification = createSubscriptionService(invoke);
