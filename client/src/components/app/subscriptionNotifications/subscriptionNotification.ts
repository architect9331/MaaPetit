import { invoke } from '@tauri-apps/api/core';
import { useAppStore } from '@/stores/appStore';
import type { ChannelDeliveryResult } from '@/stores/types';
import { normalizeDeliveryResult } from '@/utils/notificationDeliveryHistory';

interface SubscriptionNotification {
  token: string;
  recipients: { id: string; type: string }[];
}

export async function beginSubscriptionNotification(kind: 'shopping' | 'vegetablePrice') {
  const plan = await invoke<SubscriptionNotification | null>('begin_subscription_notification', { kind });
  if (!plan) return null;
  const { token, recipients } = plan;
  return {
    async submit(title: string, body: string) {
      const state = useAppStore.getState();
      const generation = state.beginNotificationDispatch(recipients.map(({ id }) => id), 'run');
      try {
        const results = await invoke<ChannelDeliveryResult[]>('submit_subscription_notification', { token, title, body });
        state.finishNotificationDispatch(generation, results, 'run');
        return results.some(result => result.success);
      } catch (error) {
        const unknown = recipients.map(({ id, type }) => normalizeDeliveryResult({ id, type, success: false }));
        state.finishNotificationDispatch(generation, unknown, 'run');
        throw error;
      }
    },
    cancel() {
      return invoke<void>('cancel_subscription_notification', { token });
    },
  };
}
