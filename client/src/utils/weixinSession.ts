import { listen } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import { useSyncExternalStore } from 'react';

// The masked recipient is display-only. Delivery uses the opaque process handle.
type Session = { id: string; automatic: boolean; recipient: string };
// Convert only known host errors to UI keys. Never display raw IPC failures.
const recoveryMessages = new Map([
  ['微信会话已失效，请解除本地绑定后重新扫码。', 'revoked'],
  ['微信绑定状态无法读写，请检查数据目录权限。', 'recover'],
  ['其他进程正在使用此目录的微信绑定，请退出另一实例后重试。', 'occupied'],
  ['系统凭据库不可用或保存失败，已暂停微信通知。请解锁凭据库后重试。', 'storage'],
  ['微信凭据缺失或版本不兼容，已暂停发送。请检查系统凭据库或清除后重新绑定。', 'repair'],
  ['上次微信凭据操作未完成，已暂停发送。请清理后重新绑定。', 'repair'],
  ['微信绑定已变更，请重新读取。', 'changed'],
]);

function recoveryMessage(error: unknown) {
  return typeof error === 'string' ? recoveryMessages.get(error) : undefined;
}

const empty = { recipient: '', id: '', automatic: false, error: '', busy: false };
let state = empty;
type ExpiredCandidate = { code: 'candidate_expired' };
type HostView = { host: string; version: number; binding: Session | null; error: string | null };
let latest: HostView | undefined;
let inFlight: { snapshot: typeof empty; invalidation?: string; view?: HostView } | undefined;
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
  const locked = session.error === 'occupied' || session.error === 'changed';
  const problem = session.error === 'revoked' ? 'expired'
    : locked ? 'sessionLocked'
    : session.busy || session.error ? 'unavailable' : null;
  return { ...session, locked, problem, canReceiveAutomatically: recipientFor(session, true) !== null };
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

export function handleWeixinResult(result: { id: string; type: string; safeErrorCode: string | null }) {
  if (result.type !== 'clawbotLive' || result.id !== state.id) return;
  const error = result.safeErrorCode === 'weixin_revoked' ? 'revoked'
    : result.safeErrorCode === 'weixin_changed' ? 'changed' : undefined;
  if (!error) return;
  // A completed write can reach the UI after the old channel's last delivery result.
  if (inFlight?.snapshot === state) inFlight.invalidation = error;
  else publish({ ...empty, error });
}

export function handleWeixinStartError(reason: unknown, replaceId?: string) {
  const error = recoveryMessage(reason);
  if (!error || state.busy || state.id !== (replaceId ?? '')) return false;
  publish({ ...empty, error });
  return true;
}

async function update(operation: () => Promise<Session | ExpiredCandidate | null>, onExpired?: () => void) {
  if (state.busy || isWeixinLab()) return false;
  const previous = state;
  const pending: NonNullable<typeof inFlight> = { snapshot: { ...state, busy: true } };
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
      const { binding, error } = pending.view;
      return !error && binding?.id === saved?.id && binding?.automatic === saved?.automatic;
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

function applyView({ binding, error }: HostView) {
  publish(error ? { ...empty, error: recoveryMessage(error) ?? 'recover' } : { ...empty, ...binding });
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
