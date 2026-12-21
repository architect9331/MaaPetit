import { listen } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import { useSyncExternalStore } from 'react';
import { recoveryMessage, sessionError } from './weixinProtocol';

// The public ID correlates receipts. Automatic grants never cross IPC.
type Session = { id: string; automatic: boolean; recipient: string };
const empty = { recipient: '', id: '', automatic: false, error: '', busy: false };
let state = empty;
type ExpiredCandidate = { code: 'candidate_expired' };
type HostView = { host: string; version: number; binding: Session | null; error: string | null; errorCode?: string | null };
let latest: HostView | undefined;
let inFlight: { previous: typeof empty; snapshot: typeof empty; invalidation?: string; view?: HostView } | undefined;
const listeners = new Set<() => void>();

function publish(next: typeof state) {
  state = next;
  listeners.forEach(listener => listener());
}
export function subscribeWeixin(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
const snapshot = () => state;
export function useWeixinSession() {
  const session = useSyncExternalStore(subscribeWeixin, snapshot, snapshot);
  const locked = session.error === 'occupied' || session.error === 'changed' || session.error === 'unknown';
  const problem = session.error === 'revoked' ? 'expired'
    : locked ? 'sessionLocked'
    : session.busy || session.error ? 'unavailable' : null;
  return {
    ...session, locked, problem,
    error: session.error === 'unknown' ? 'recover' : session.error,
    canReceiveAutomatically: recipientFor(session, true) !== null,
  };
}
export function setWeixinSession(id: string, automatic = false, recipient = '') {
  publish({ ...empty, id, automatic, recipient });
}
export function isWeixinLab() {
  return import.meta.env.VITE_CLAWBOT_LAB === '1';
}
function recipientFor(session: typeof state, automatic: boolean) {
  if (isWeixinLab() || !session.id) return null;
  if (automatic && (session.busy || !session.automatic)) return null;
  return { type: 'clawbotLive', id: session.id };
}
export function currentWeixin() {
  return recipientFor(state, false);
}
export function automaticWeixin() {
  return recipientFor(state, true);
}

// A binding can retain its public ID across off/on cycles. A late receipt
// belongs to the captured view, even if its replacement shows the same ID.
export function trackWeixinDelivery() {
  const captured = state;
  return (result: { id: string; type: string; safeErrorCode: string | null }) => {
    if (result.type !== 'clawbotLive' || !captured.id || result.id !== captured.id) return;
    if (captured !== state && captured !== inFlight?.previous) return;
    const error = result.safeErrorCode === 'weixin_revoked' ? 'revoked'
      : result.safeErrorCode === 'weixin_changed' ? 'changed' : undefined;
    if (!error) return;
    if (inFlight?.snapshot === state) inFlight.invalidation = error;
    else publish({ ...empty, error });
  };
}

export function handleWeixinStartError(reason: unknown, replaceId?: string) {
  const error = recoveryMessage(reason);
  // An interrupted QR request does not by itself invalidate an existing binding.
  if (!error || error === 'unknown' || state.busy || state.id !== (replaceId ?? '')) return false;
  publish({ ...empty, error });
  return true;
}

async function update(operation: () => Promise<Session | ExpiredCandidate | null>, onExpired?: () => void) {
  if (state.busy || isWeixinLab()) return false;
  const previous = state;
  const pending: NonNullable<typeof inFlight> = { previous, snapshot: { ...state, busy: true } };
  inFlight = pending;
  publish(pending.snapshot);
  try {
    const saved = await operation();
    if (state !== pending.snapshot) return false;
    // A newer host event owns the outcome. Never publish the stale IPC reply.
    if (pending.view) {
      if (saved && 'code' in saved) {
        onExpired?.();
        return false;
      }
      const { binding } = pending.view;
      return !sessionError(pending.view) && binding?.id === saved?.id && binding?.automatic === saved?.automatic;
    }
    if (saved && 'code' in saved) {
      publish(pending.invalidation ? { ...empty, error: pending.invalidation } : previous);
      onExpired?.();
      return false;
    }
    if (pending.invalidation && saved?.id === previous.id) {
      publish({ ...empty, error: pending.invalidation });
      return false;
    }
    setWeixinSession(saved?.id ?? '', saved?.automatic, saved?.recipient);
    return true;
  } catch (error) {
    if (state !== pending.snapshot || pending.view) return false;
    publish({ ...empty, error: recoveryMessage(error) ?? 'recover' });
    return false;
  } finally {
    if (inFlight === pending) {
      inFlight = undefined;
      if (pending.view) applyView(pending.view);
    }
  }
}

// Only an authoritative read may establish a new host after a restart.
export function acceptWeixinView(view: HostView, read = false) {
  if (latest?.host !== view.host && !read) return;
  if (latest?.host === view.host && latest.version >= view.version) return;
  latest = view;
  if (inFlight) inFlight.view = view;
  else applyView(view);
}

function applyView(view: HostView) {
  const error = sessionError(view);
  publish(error ? { ...empty, error } : { ...empty, ...view.binding });
}

let watching: Promise<boolean> | undefined;
export function watchWeixinSession() {
  return watching ??= connect().catch(() => {
    watching = undefined;
    return false;
  });
}

async function connect() {
  // Queue changes until we know which host owns this window.
  let pending: HostView[] | undefined = [];
  const stop = await listen<HostView>('wx-session', ({ payload }) => {
    if (pending) pending.push(payload);
    else acceptWeixinView(payload);
  });
  let generation = 0;
  async function read() {
    const current = ++generation;
    const view = await invoke<HostView>('wx_snapshot');
    if (current === generation) acceptWeixinView(view, true);
  }
  try {
    await read();
  } catch (error) {
    stop();
    throw error;
  }
  pending.forEach(view => acceptWeixinView(view));
  pending = undefined;
  // One listener per main window. Focus recovery never reopens the vault.
  window.addEventListener('focus', () => { void read().catch(() => undefined); });
  if (latest?.version === 0) return restoreWeixinSession();
  return !state.error;
}

export function restoreWeixinSession() {
  return update(() => invoke<Session | null>('wx_restore'));
}
export function confirmWeixin(id: string, onExpired?: () => void) {
  return update(() => invoke<Session | ExpiredCandidate>('wx_confirm', { id }), onExpired);
}
export function saveWeixinAutomatic(enabled: boolean) {
  const { id, recipient } = state;
  return update(async () => {
    await invoke('wx_set_automatic', { id, enabled });
    return { id, recipient, automatic: enabled };
  });
}
export function unlinkWeixin() {
  return update(async () => {
    await invoke('wx_unlink');
    return null;
  });
}
