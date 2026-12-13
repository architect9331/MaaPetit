import { invoke } from '@tauri-apps/api/core';
import { useSyncExternalStore } from 'react';

// Only an opaque process handle crosses IPC. Never serialize it into notification configs.
type Session = { id: string; automatic: boolean };
const empty = { id: '', automatic: false, error: '', busy: false };
let state = empty;
const listeners = new Set<() => void>();

function publish(next: typeof state) {
  state = next;
  listeners.forEach(listener => listener());
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
const snapshot = () => state;
export function useWeixinSession() {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
export function setWeixinSession(id: string, automatic = false) {
  publish({ ...empty, id, automatic });
}
export function currentWeixin() {
  return import.meta.env.VITE_CLAWBOT_LIVE === '1' && state.id
    ? { type: 'clawbotLive', id: state.id } : null;
}
export function automaticWeixin() {
  return !state.busy && state.automatic ? currentWeixin() : null;
}

async function update(operation: () => Promise<Session | null>) {
  if (state.busy || import.meta.env.VITE_CLAWBOT_LIVE !== '1') return false;
  publish({ ...state, busy: true });
  try {
    const saved = await operation();
    setWeixinSession(saved?.id ?? '', saved?.automatic);
    return true;
  } catch {
    publish({ ...empty, error: '无法确认本机绑定状态，微信通知已暂停。请检查系统凭据库和目录权限，退出其他实例后重新读取。上次修改可能未保存。' });
    return false;
  }
}

export function restoreWeixinSession() {
  return update(() => invoke<Session | null>('wx_restore'));
}
export function confirmWeixin(id: string) {
  return update(async () => {
    await invoke('wx_confirm', { id });
    return { id, automatic: false };
  });
}
export function saveWeixinAutomatic(enabled: boolean) {
  const { id } = state;
  return update(async () => {
    await invoke('wx_set_automatic', { id, enabled });
    return { id, automatic: enabled };
  });
}
export function unlinkWeixin() {
  return update(async () => {
    await invoke('wx_unlink');
    return null;
  });
}
