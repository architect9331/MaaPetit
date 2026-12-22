import { channelKey, deliveryStatuses, type ChannelDeliveryResult, type DeliveryTarget } from './delivery';

export type ChannelReply = ChannelDeliveryResult
  | (Pick<ChannelDeliveryResult, 'id' | 'type' | 'success'> & { error?: string | null });

// Only the requested identity owns the reply. A missing or mismatched response
// cannot prove that a send did not happen, even if it reports success for another ID.
export function receiptFor(target: DeliveryTarget, result: ChannelReply | null): ChannelDeliveryResult {
  if (!result || target.id !== result.id || target.type !== result.type) return unknownReceipt(target);
  if ('status' in result) return fromEvidence(result);
  return result.success === true ? unsegmentedReceipt(result, 'accepted') : unknownReceipt(result);
}

// A v2 status wins over an inconsistent legacy flag. Select only receipt fields
// so draft configuration and arbitrary IPC errors cannot enter local history.
function fromEvidence(result: ChannelDeliveryResult): ChannelDeliveryResult {
  if (!deliveryStatuses.includes(result.status)) return unknownReceipt(result);
  const { id, type, status, phase, acceptedSegments, totalSegments, currentSegment, safeErrorCode } = result;
  return {
    id, type, status, success: status === 'accepted', error: null,
    phase, acceptedSegments, totalSegments, safeErrorCode,
    currentSegment: currentSegment && { index: currentSegment.index, state: currentSegment.state },
  };
}

// A legacy acknowledgement and a lost reply carry no per-segment evidence.
// Project only the identity, even if the caller supplied the entire channel.
function unsegmentedReceipt({ id, type }: DeliveryTarget, status: 'accepted' | 'unknown'): ChannelDeliveryResult {
  return {
    id, type, status, success: status === 'accepted', error: null,
    phase: status === 'accepted' ? 'finished' : null,
    acceptedSegments: 0, totalSegments: null,
    currentSegment: { index: null, state: status },
    safeErrorCode: null,
  };
}

function unknownReceipt(target: DeliveryTarget): ChannelDeliveryResult {
  return unsegmentedReceipt(target, 'unknown');
}

function notAttempted({ id, type }: DeliveryTarget): ChannelDeliveryResult {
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

function matchReplies(recipients: readonly DeliveryTarget[], results: readonly ChannelReply[] | null) {
  // An unseen original is not attempted only when the host returned a complete,
  // well-formed list. Duplicates are ambiguous even when their statuses agree.
  const replies = new Map<string, ChannelReply | null | undefined>();
  const keys = recipients.map(channelKey);
  for (const key of keys) replies.set(key, replies.has(key) ? null : undefined);
  let incomplete = !Array.isArray(results);
  if (Array.isArray(results)) {
    for (const reply of results) {
      const key = typeof reply?.id === 'string' && typeof reply.type === 'string' && channelKey(reply);
      if (!key || !replies.has(key)) {
        incomplete = true;
        continue;
      }
      if (replies.get(key) !== undefined) {
        // A duplicate can occupy a missing target's slot in the batch.
        incomplete = true;
        replies.set(key, null);
        continue;
      }
      replies.set(key, reply);
    }
  }
  return recipients.map((target, index) => {
    const reply = replies.get(keys[index]);
    if (reply === undefined && !incomplete) return notAttempted(target);
    return receiptFor(target, reply ?? null);
  });
}

export function settleSubscription(recipients: readonly DeliveryTarget[], results: readonly ChannelReply[] | null) {
  const receipts = matchReplies(recipients, results);
  return { receipts, outcome: outcome(receipts) };
}
