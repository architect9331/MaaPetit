/**
 * What the player waits for on 聚合站: while the client is open, whichever page it shows, somebody looks from time to time, and sends what there
 * is to the player's own channels. How often, for how long, and that nothing goes out twice is the same for all of them and stands here. What
 * one of them looks for and what it says is in a file of its own: `shoppingReminders.ts`, `priceAlerts.ts`.
 */
import { useEffect } from 'react';
import { sourceForServer, type AggregatorSource } from '@/catalog/aggregatorSource';
import { aggregatorWindowKey } from '@/catalog/listing';
import { beginSubscriptionNotification } from '@/services/subscriptionNotification';
import { useAppStore } from '@/stores/appStore';
import { loggers } from '@/utils/logger';
import { isTauri } from '@/utils/paths';

/** By the kind that the host knows them by, in which list they look: what is found counts for as long as that list does */
const endpoints = { shopping: 'shop_items', vegetablePrice: 'vegetable_prices' } as const;
type Kind = keyof typeof endpoints;
type Endpoint = (typeof endpoints)[Kind];
type Plan = NonNullable<Awaited<ReturnType<typeof beginSubscriptionNotification>>>;

// Match the host's pre-submission lease: ten sequential 20s lookups plus IPC overhead.
// Once the host has the request it owns delivery and the original receipt still settles.
const LOOKUP_BUDGET_MS = 4 * 60_000;
// After submission the host keeps its slot for 120s. Detach the waiter at
// expiry, but let even a late receipt settle against the original request ID.
const SUBMISSION_LIFETIME_MS = 120_000;
const RETRY_MS = 5 * 60_000;

/** Taken, refused, or nobody knows: then it may have arrived */
export type Delivered = boolean | 'unconfirmed';

/** One look at the site */
export interface Check {
  source: AggregatorSource;
  checkedAt: number;
  requestId: string;
  /** Whether what was found still counts. Afterwards nothing goes out any more */
  current(): boolean;
  /** Sends the message, at most once */
  submit(title: string, content: string): Promise<Delivered>;
}

export interface SubscriptionCheck<T> {
  kind: Kind;
  intervalMs: number;
  minWakeMs?: number;
  /** What there is to look for now; nothing when there is no need to look */
  due(now: number): T | undefined;
  run(input: T, check: Check): Promise<'retry' | 'done'>;
}

/** Changes with the server, and whenever the list has new things in it */
function windowOf(endpoint: Endpoint, now = Date.now()) {
  const source = sourceForServer(useAppStore.getState().gameServer);
  return source + ':' + aggregatorWindowKey(endpoint, now, source);
}

/** The server and the list as they are at the beginning, and whether they are that still. Back on the first server is not the same: the player has seen others since */
export function captureWindow(endpoint: Endpoint, checkedAt: number) {
  const source = sourceForServer(useAppStore.getState().gameServer);
  const windowKey = aggregatorWindowKey(endpoint, checkedAt, source);
  let changed = false;
  const release = useAppStore.subscribe(state => {
    if (sourceForServer(state.gameServer) !== source) changed = true;
  });
  return {
    source,
    release,
    current: () => !changed && aggregatorWindowKey(endpoint, Date.now(), source) === windowKey,
  };
}

/**
 * Messages that go out once. What is in one is noted before it goes (`mark`), for the client may be closed before there is an answer, and what
 * became of it afterwards: only what was certainly refused may go out again. A note that could not be saved is saved before the next one goes.
 */
export function createDelivery() {
  const unsaved: (() => boolean)[] = [];

  /** Whether everything is noted */
  function settle(): boolean {
    while (unsaved.length) {
      if (!unsaved[0]()) return false;
      unsaved.shift();
    }
    return true;
  }

  /** `mark` gives back how to note whether it was taken, and null when it must not go out */
  async function send(current: () => boolean, mark: () => ((taken: boolean) => boolean) | null, submit: () => Promise<Delivered>): Promise<Delivered> {
    if (!settle() || !current()) return false;
    const note = mark();
    if (!note) return false;
    let result: Delivered;
    try {
      // Writing the marker can run listeners that change the server or unmount the view.
      result = current() ? await submit() : false;
    } catch {
      return 'unconfirmed';
    }
    if (result === 'unconfirmed') return result;
    unsaved.push(() => note(result === true));
    settle();
    return result;
  }

  return { settle, send };
}

async function release(plan: Plan) {
  try {
    await plan.cancel();
  } catch (error) {
    loggers.app.warn('聚合站通知计划暂时无法释放:', error);
  }
}

function startCheck<T>(policy: SubscriptionCheck<T>, input: T, checkedAt: number) {
  const batch = captureWindow(endpoints[policy.kind], checkedAt);
  const controller = new AbortController();
  const { signal } = controller;
  let deadline = checkedAt + LOOKUP_BUDGET_MS;
  const current = () => !signal.aborted && batch.current() && Date.now() < deadline;
  let plan: Plan | undefined;
  let submitted = false;
  function relinquish() {
    if (plan) void release(plan);
    plan = undefined;
  }
  const stopped = new Promise<'retry' | 'done'>(resolve => {
    signal.addEventListener('abort', () => {
      batch.release();
      if (!submitted) relinquish();
      resolve(submitted ? 'done' : 'retry');
    }, { once: true });
  });
  let timer = setTimeout(() => controller.abort(), LOOKUP_BUDGET_MS);

  async function run() {
    const grant = await beginSubscriptionNotification(policy.kind);
    if (!grant) return 'unavailable' as const;
    plan = grant;
    if (!current()) return 'retry' as const;
    const result = await policy.run(input, {
      source: batch.source, checkedAt, requestId: grant.requestId, current,
      async submit(title, content) {
        if (!current() || submitted) return false;
        submitted = true;
        clearTimeout(timer);
        deadline = Date.now() + SUBMISSION_LIFETIME_MS;
        timer = setTimeout(() => controller.abort(), SUBMISSION_LIFETIME_MS);
        const { outcome } = await grant.submit(title, content);
        return outcome === 'unconfirmed' ? outcome : outcome === 'accepted';
      },
    });
    return !submitted && !current() ? 'retry' as const : result;
  }

  async function complete() {
    try {
      // A grant can arrive after cleanup. Its owner still releases it exactly once.
      return await Promise.race([run().finally(relinquish), stopped]);
    } catch (error) {
      loggers.app.warn('聚合站提醒暂时无法发送:', policy.kind, error);
      return 'retry' as const;
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  }

  return {
    result: complete(),
    sameWindow: batch.current,
    stop: () => controller.abort(),
    // A suspended page can receive focus before its timeout fires.
    wake: () => {
      if (Date.now() >= deadline || (!submitted && !batch.current())) controller.abort();
    },
  };
}

export function useSubscriptionCheck<T>(policy: SubscriptionCheck<T>) {
  // The initial store has a temporary CN source until the host and saved settings load.
  const ready = useAppStore(state => state.configPersistenceReady);
  useEffect(() => {
    if (!ready || !isTauri()) return;
    const endpoint = endpoints[policy.kind];
    let active = true;
    let running: ReturnType<typeof startCheck> | undefined;
    let nextCheck = 0;
    let lastWindow = windowOf(endpoint);
    async function check() {
      if (!active) return;
      if (running) {
        running.wake();
        return;
      }
      const now = Date.now();
      const stamp = windowOf(endpoint, now);
      if (stamp !== lastWindow) nextCheck = 0;
      lastWindow = stamp;
      if (now < nextCheck) return;
      const input = policy.due(now);
      if (input === undefined) return;
      const checkInFlight = startCheck(policy, input, now);
      running = checkInFlight;
      const result = await checkInFlight.result;
      running = undefined;
      if (!active) return;
      if (!checkInFlight.sameWindow()) {
        nextCheck = 0;
        void check();
      } else if (result !== 'unavailable') {
        nextCheck = Date.now() + (result === 'retry' ? RETRY_MS : policy.minWakeMs ?? 0);
      }
    }

    const onWake = () => { void check(); };
    const onVisible = () => { if (document.visibilityState === 'visible') onWake(); };
    // A Strict Mode mount may be cleaned up synchronously.
    queueMicrotask(onWake);
    const timer = window.setInterval(onWake, policy.intervalMs);
    window.addEventListener('focus', onWake);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      active = false;
      running?.stop();
      window.clearInterval(timer);
      window.removeEventListener('focus', onWake);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [policy, ready]);
}
