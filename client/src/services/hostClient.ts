/** One invocation surface. Only this adapter selects a transport. */
import { subscribeBackendEvent } from '@/utils/backendEvent';
import { onJournalChanged, type JournalEvent } from './wsService';
import { invoke } from '@tauri-apps/api/core';
import { isTauri } from '@/utils/paths';
import { apiGet, apiPost, apiPut } from '@/utils/backendApi';

export function query<T>(command: string, path: string, args?: Record<string,unknown>): Promise<T> {
  return isTauri() ? (args ? invoke<T>(command, args) : invoke<T>(command)) : apiGet<T>(path);
}

export function command<T>(name: string, path: string, body?: Record<string, unknown>): Promise<T> {
  if (isTauri()) return body ? invoke<T>(name, body) : invoke<T>(name);
  return apiPost<T>(path, body ?? {});
}

export async function commitConfig(body: Record<string, unknown>, portable = false): Promise<number> {
  if (isTauri()) return portable ? invoke<number>('config_import', {payload: body}) : invoke<number>('save_config', body);
  return (await apiPut<{ revision: number }>('/config', body)).revision;
}

export function watchJournal(event: JournalEvent, refresh: () => void) {
  return subscribeBackendEvent(event, refresh, () => onJournalChanged(event, refresh));
}
