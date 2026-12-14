import { invoke } from '@tauri-apps/api/core';
import { useSyncExternalStore } from 'react';

// The masked recipient is display-only. Delivery uses the opaque process handle.
type Session = { id: string; automatic: boolean; recipient: string };
const revoked = '微信会话已失效，请解除本地绑定后重新扫码。';
const directoryLocked = '其他进程正在使用此目录的微信绑定，请退出另一实例后重试。';
const recoveryMessages = new Set([
  revoked,
  '微信绑定状态无法读写，请检查数据目录权限。',
  directoryLocked,
  '系统凭据库不可用或保存失败，已暂停微信通知。请解锁凭据库后重试。',
  '微信凭据缺失或版本不兼容，已暂停发送。请检查系统凭据库或清除后重新绑定。',
  '上次微信凭据操作未完成，已暂停发送。请清理后重新绑定。',
  '微信绑定已变更，请重新读取。',
]);
const empty = { recipient: '', id: '', automatic: false, error: '', busy: false };
let state = empty;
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
  return { ...session, locked: session.error === directoryLocked };
}
export function setWeixinSession(id: string, automatic = false, recipient = '') {
  publish({ ...empty, id, automatic, recipient });
}
export function isWeixinLab() {
  return import.meta.env.VITE_CLAWBOT_LAB === '1';
}
export function currentWeixin() {
  return !isWeixinLab() && state.id
    ? { type: 'clawbotLive', id: state.id } : null;
}
export function automaticWeixin() {
  return !state.busy && state.automatic ? currentWeixin() : null;
}

export function handleWeixinResult(result: { id: string; type: string; safeErrorCode: string | null }) {
  if (result.type === 'clawbotLive' && result.id === state.id && result.safeErrorCode === 'weixin_revoked') {
    publish({ ...empty, error: revoked });
  }
}

async function update(operation: () => Promise<Session | null>) {
  if (state.busy || isWeixinLab()) return false;
  const pending = { ...state, busy: true };
  publish(pending);
  try {
    const saved = await operation();
    if (state !== pending) return false;
    setWeixinSession(saved?.id ?? '', saved?.automatic, saved?.recipient);
    return true;
  } catch (error) {
    if (state !== pending) return false;
    publish({ ...empty, error: typeof error === 'string' && recoveryMessages.has(error) ? error : '无法确认本机绑定状态，微信通知已暂停。请检查系统凭据库和目录权限，退出其他实例后重新读取。上次修改可能未保存。' });
    return false;
  }
}

export function restoreWeixinSession() {
  return update(() => invoke<Session | null>('wx_restore'));
}
export function confirmWeixin(id: string) {
  return update(() => invoke<Session>('wx_confirm', { id }));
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
