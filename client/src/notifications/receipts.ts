import type { ChannelDeliveryResult } from '@/notifications/delivery';

export type LegacyChannelResult = Pick<ChannelDeliveryResult, 'id' | 'type' | 'success'> & { error?: string | null };

export function normalizeDeliveryResult(result: ChannelDeliveryResult | LegacyChannelResult): ChannelDeliveryResult {
  if ('status' in result) {
    // The v2 status wins over an inconsistent legacy flag. Never forward
    // untrusted host error strings into a card or local history.
    const normalized = { ...result, success: result.status === 'accepted' };
    if ('error' in normalized) normalized.error = null;
    return normalized;
  }
  return result.success ? unsegmentedReceipt(result, 'accepted') : unknownReceipt(result);
}

type Target = Pick<ChannelDeliveryResult, 'id' | 'type'>;

// A legacy acknowledgement and a lost reply carry no per-segment evidence.
// Project only the identity, even if the caller supplied the entire channel.
function unsegmentedReceipt({ id, type }: Target, status: 'accepted' | 'unknown'): ChannelDeliveryResult {
  return {
    id, type, status, success: status === 'accepted', error: null,
    phase: status === 'accepted' ? 'finished' : null,
    acceptedSegments: 0, totalSegments: null,
    currentSegment: { index: null, state: status },
    safeErrorCode: null,
  };
}

export function unknownReceipt(target: Target): ChannelDeliveryResult {
  return unsegmentedReceipt(target, 'unknown');
}

function notAttempted({ id, type }: Target): ChannelDeliveryResult {
  return {
    id, type, success: false, status: 'not_attempted', error: null,
    phase: 'validation', acceptedSegments: 0, totalSegments: null,
    currentSegment: { index: null, state: 'not_started' }, safeErrorCode: null,
  };
}

function outcome(receipts: ChannelDeliveryResult[]) {
  if (receipts.some(result => result.success)) return 'accepted' as const;
  return receipts.some(result => result.status === 'unknown' || result.status === 'partial')
    ? 'unconfirmed' as const : 'notAccepted' as const;
}

export function settleSubscription(recipients: readonly Target[], results: readonly ChannelDeliveryResult[] | null) {
  const receipts = recipients.map(({ id, type }): ChannelDeliveryResult => {
    const matches = (candidate: Target) => candidate.id === id && candidate.type === type;
    const replies = results?.filter(matches);
    // Lost IPC or ambiguous identity cannot prove that a send was skipped.
    if (!replies || replies.length > 1 || recipients.filter(matches).length > 1) {
      return unknownReceipt({ id, type });
    }
    return replies[0] ?? notAttempted({ id, type });
  });
  return { receipts, outcome: outcome(receipts) };
}
