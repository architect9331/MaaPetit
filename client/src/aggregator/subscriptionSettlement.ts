/** A lost reply must keep the existing marker until the producer's next distinct event. */
export type SubscriptionResult = boolean | 'unconfirmed';

// A late receipt and its successor may both need to retry a failed write.
// Each write re-reads storage and changes only its own request's markers.
export function subscriptionSettlement() {
  const pending: (() => boolean)[] = [];

  function flush(): boolean {
    while (pending.length) {
      if (!pending[0]()) return false;
      pending.shift();
    }
    return true;
  }

  async function dispatch(
    current: () => boolean,
    mark: () => boolean,
    send: () => Promise<SubscriptionResult>,
    settle: (accepted: boolean) => boolean,
  ): Promise<SubscriptionResult> {
    if (!current() || !mark()) return false;
    let result: SubscriptionResult;
    try {
      // Writing the marker can run listeners that change the market or unmount the view.
      result = current() ? await send() : false;
    } catch {
      return 'unconfirmed';
    }
    if (result === 'unconfirmed') return result;
    pending.push(() => settle(result));
    flush();
    return result;
  }

  return { flush, dispatch };
}
