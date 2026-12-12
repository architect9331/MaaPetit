import { invoke } from '@tauri-apps/api/core';
import { isTauri } from '@/utils/paths';

export interface DesktopCloneStatus {
  supported: boolean;
  child_sessions_enabled: boolean;
  helper_running: boolean;
  session_id: number | null;
  clone_app_ready: boolean;
  is_child_instance: boolean;
}

export const desktopCloneService = {
  isSupported(): Promise<boolean> {
    return isTauri() ? invoke<boolean>('desktop_clone_is_supported') : Promise.resolve(false);
  },

  isChildInstance(): Promise<boolean> {
    return isTauri()
      ? invoke<boolean>('desktop_clone_is_child_instance')
      : Promise.resolve(false);
  },

  getStatus(): Promise<DesktopCloneStatus> {
    return invoke<DesktopCloneStatus>('desktop_clone_status');
  },

  start(): Promise<void> {
    return invoke<void>('desktop_clone_start');
  },

  stop(): Promise<void> {
    return invoke<void>('desktop_clone_stop');
  },

  markReady(): Promise<void> {
    return invoke<void>('desktop_clone_mark_ready');
  },
};
