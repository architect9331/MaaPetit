import { create } from 'zustand';
import { subscribeWithSelector } from 'zustand/middleware';
import type { AppState } from './types';
import { createConfigPersistence } from './app/configPersistenceSlice';
import { createPreferencesSlice } from './app/preferencesSlice';
import { createTabsAndTasksSlice } from './app/tabsAndTasksSlice';
import { createRuntimeConnectionSlice } from './app/runtimeConnectionSlice';
import { createOverlayAndWindowSlice } from './app/overlayAndWindowSlice';
import { createUpdateSlice } from './app/updateSlice';
import { createNotificationsSlice, subscribeNotifications } from './app/notificationsSlice';

export { normalizeFishingOverlaySettings, normalizeWindowPinSettings } from './app/overlayAndWindowSlice';
export { SLOW_DOWNLOAD_DURATION_MS } from './app/updateSlice';

// 重新导出类型供外部使用
export type {
  DownloadProgress,
  DownloadStatus,
  ImportConfigOptions,
  InstallStatus,
  JustUpdatedInfo,
  Language,
  LogEntry,
  LogType,
  PageView,
  ScheduleExecutionInfo,
  TaskRunStatus,
  Theme,
  UpdateInfo,
} from './types';

const persistence = createConfigPersistence((): AppState => useAppStore.getState());

export const useAppStore = create<AppState>()(
  subscribeWithSelector((set, get) => ({
    ...persistence.createConfigPersistenceSlice(set, get),
    ...createPreferencesSlice(set, get),
    ...createTabsAndTasksSlice(set, get),
    ...createRuntimeConnectionSlice(set, get),
    ...createOverlayAndWindowSlice(set, get),
    ...createUpdateSlice(set),
    ...createNotificationsSlice(set, get),
  })),
);

subscribeNotifications(useAppStore);
persistence.subscribe(useAppStore);

export const {
  commitPairedChannel,
  hasPendingConfigSave,
  flushPendingConfig,
  flushConfig,
  flushSaveConfig,
  flushSaveConfigAsync,
} = persistence;
