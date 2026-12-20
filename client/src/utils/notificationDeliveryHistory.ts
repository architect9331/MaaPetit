import type { AppState, ChannelDeliveryResult, DeliveryHistory, DeliverySource } from '@/stores/types';
import type { ExternalNotificationConfig } from '@/types/config';
import { isChannelLocked } from './lockedSecrets';

type Target = Pick<ChannelDeliveryResult, 'type' | 'id'>;

export function testKey({ type, id }: Target) {
  return JSON.stringify([type, id]);
}

export function beginDelivery(
  history: DeliveryHistory, targets: readonly Target[], source: DeliverySource, started = performance.now(),
): DeliveryHistory {
  const generation = history.generation + 1;
  if (source !== 'test') return { ...history, generation };
  const manual = new Map(history.manual);
  for (const target of targets) {
    manual.set(testKey(target), { generation, started, result: null });
  }
  return { ...history, generation, manual };
}

export function finishDelivery(
  history: DeliveryHistory, generation: number, results: ChannelDeliveryResult[], source: DeliverySource, at: number,
): DeliveryHistory {
  const latest = history.generation === generation ? { at, source, results } : history.latest;
  if (source !== 'test') return { ...history, latest };
  const manual = new Map(history.manual);
  for (const [key, attempt] of manual) {
    if (attempt.generation !== generation || attempt.result) continue;
    const matches = results.filter(result => testKey(result) === key);
    if (matches.length === 1) manual.set(key, { ...attempt, result: matches[0] });
    else manual.delete(key);
  }
  return { ...history, manual, latest };
}

// Compare live values only. No credential, hash or draft snapshot belongs in history.
function sameDraft(a: ExternalNotificationConfig, b: ExternalNotificationConfig) {
  if (a.type === 'customWebhook' && b.type === 'customWebhook') {
    return a.url === b.url && a.headers === b.headers && a.body === b.body;
  }
  return a.type === 'qqBot' && b.type === 'qqBot'
    && a.appId === b.appId && a.appSecret === b.appSecret && a.userOpenid === b.userOpenid
    && (a.format ?? 'plain') === (b.format ?? 'plain');
}

type Settings = Pick<AppState, 'externalNotification' | 'lockedSecrets'>;

// A draft edit revokes the current slot immediately, even on A → B → A.
// Only a new test can recreate it, always with a fresh monotonic generation.
export function reconcileTests(history: DeliveryHistory, before: Settings, after: Settings): DeliveryHistory {
  if (!history.manual.size) return history;
  const previous = before.externalNotification.configs;
  const current = after.externalNotification.configs;
  const manual = new Map(history.manual);
  for (const config of previous) {
    const key = testKey(config);
    if (!manual.has(key)) continue;
    const matches = current.filter(c => c.id === config.id);
    if (matches.length !== 1 || !sameDraft(config, matches[0])
      || isChannelLocked(after.lockedSecrets, config.id, current.indexOf(matches[0]))) {
      manual.delete(key);
    }
  }
  return manual.size === history.manual.size ? history : { ...history, manual };
}

export type LegacyChannelResult = Pick<ChannelDeliveryResult, 'id' | 'type' | 'success'> & { error?: string | null };

export function normalizeDeliveryResult(result: ChannelDeliveryResult | LegacyChannelResult): ChannelDeliveryResult {
  if ('status' in result) {
    // The v2 status wins over an inconsistent legacy flag. Never forward
    // untrusted host error strings into a card or local history.
    const normalized = { ...result, success: result.status === 'accepted' };
    if ('error' in normalized) normalized.error = null;
    return normalized;
  }
  return {
    ...result,
    error: null,
    status: result.success ? 'accepted' : 'unknown',
    phase: result.success ? 'finished' : null,
    acceptedSegments: 0,
    totalSegments: null,
    currentSegment: { index: null, state: result.success ? 'accepted' : 'unknown' },
    safeErrorCode: null,
  };
}
