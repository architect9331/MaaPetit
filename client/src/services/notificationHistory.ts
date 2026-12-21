import type { NotificationHistorySnapshot } from '@/notifications/delivery';
import { ApiGetError } from '@/utils/backendApi';
import { query } from './hostClient';

export type HistoryRead =
  | { status: 'loading' | 'legacy' | 'unavailable' }
  | { status: 'ready' | 'stale'; snapshot: NotificationHistorySnapshot };

// Only older adapters and Tauri's missing-command rejection need text matching.
function legacyStatus(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  if (/^command notification_delivery_history not found$/i.test(message)) return 404;
  return Number(/^API GET \/notifications\/history failed \((401|403|404)\)(?::|$)/.exec(message)?.[1]);
}

export function staleHistory(previous: HistoryRead): HistoryRead {
  return 'snapshot' in previous
    ? { status: 'stale', snapshot: previous.snapshot }
    : { status: 'unavailable' };
}

export async function readHistory(): Promise<HistoryRead | null> {
  try {
    const snapshot = await query<NotificationHistorySnapshot>('notification_delivery_history', '/notifications/history');
    return snapshot ? { status: 'ready', snapshot } : null;
  } catch (error) {
    const status = error instanceof ApiGetError ? error.status : legacyStatus(error);
    if (status === 401 || status === 403) return { status: 'unavailable' };
    if (status === 404) return { status: 'legacy' };
    return null;
  }
}
