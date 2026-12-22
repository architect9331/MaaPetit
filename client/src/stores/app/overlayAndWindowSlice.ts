import type {
  FishingOverlayPosition,
  FishingOverlaySettings,
  HdrCaptureMode,
  WindowPinSettings,
} from '@/types/config';
import {
  clampAddTaskPanelHeight,
  defaultAddTaskPanelHeight,
  defaultDebugOverlaySettings,
  defaultFishingOverlaySettings,
  defaultWindowPinSettings,
  normalizeDebugOverlaySettings,
  defaultWindowSize,
} from '@/types/config';
import { loggers } from '@/utils/logger';
import { invoke } from '@tauri-apps/api/core';
import { patchWebUILayout } from '@/services/appearanceStorage';
import { isTauri } from '@/utils/paths';
import type { AppState } from '../types';
import type { AppStore } from './storeTypes';

export function normalizeHdrCaptureMode(raw: unknown): HdrCaptureMode {
  return raw === 'force' || raw === 'off' ? raw : 'auto';
}

const VALID_OVERLAY_POSITIONS: readonly FishingOverlayPosition[] = [
  'top-right',
  'top-left',
  'bottom-right',
  'bottom-left',
  'top-center',
  'bottom-center',
  'custom',
];

const VALID_ISLAND_THEMES = ['dark', 'light', 'aurora', 'system'] as const;
const VALID_ISLAND_COLLAPSE_MODES = ['pinned-header', 'auto-dot', 'hover-only', 'never'] as const;

export function normalizeFishingOverlaySettings(
  raw?: Partial<FishingOverlaySettings> | null,
): FishingOverlaySettings {
  if (!raw || typeof raw !== 'object') {
    return { ...defaultFishingOverlaySettings };
  }
  const hasLegacyConfig = Object.keys(raw).length > 0;
  // 方案 A：新用户（无历史配置）默认体验灵动岛 + 顶部居中；存量老用户配置（缺 uiMode）默认保留原版经典样式，零破坏迁移。
  const uiMode: FishingOverlaySettings['uiMode'] =
    raw.uiMode === 'classic' || raw.uiMode === 'dynamic-island'
      ? raw.uiMode
      : hasLegacyConfig
        ? 'classic'
        : defaultFishingOverlaySettings.uiMode;
  const defaultPosition: FishingOverlayPosition =
    uiMode === 'classic' ? 'top-right' : defaultFishingOverlaySettings.position;
  const position = VALID_OVERLAY_POSITIONS.includes(raw.position as FishingOverlayPosition)
    ? (raw.position as FishingOverlayPosition)
    : defaultPosition;
  const showMode = raw.showMode === 'always' ? 'always' : 'fishing';
  const placementMode: FishingOverlaySettings['placementMode'] =
    raw.placementMode === 'desktop' ? 'desktop' : 'game';
  const rawOpacity = Number(raw.opacity);
  const opacity = Number.isFinite(rawOpacity)
    ? Math.max(45, Math.min(95, Math.round(rawOpacity)))
    : defaultFishingOverlaySettings.opacity;
  const customX =
    typeof raw.customX === 'number' && Number.isFinite(raw.customX) ? Math.round(raw.customX) : undefined;
  const customY =
    typeof raw.customY === 'number' && Number.isFinite(raw.customY) ? Math.round(raw.customY) : undefined;
  const desktopCustomX =
    typeof raw.desktopCustomX === 'number' && Number.isFinite(raw.desktopCustomX)
      ? Math.round(raw.desktopCustomX)
      : undefined;
  const desktopCustomY =
    typeof raw.desktopCustomY === 'number' && Number.isFinite(raw.desktopCustomY)
      ? Math.round(raw.desktopCustomY)
      : undefined;
  const islandTheme = (VALID_ISLAND_THEMES as readonly string[]).includes(raw.islandTheme ?? '')
    ? (raw.islandTheme as FishingOverlaySettings['islandTheme'])
    : defaultFishingOverlaySettings.islandTheme;
  const islandCollapseMode = (VALID_ISLAND_COLLAPSE_MODES as readonly string[]).includes(
    raw.islandCollapseMode ?? '',
  )
    ? (raw.islandCollapseMode as FishingOverlaySettings['islandCollapseMode'])
    : defaultFishingOverlaySettings.islandCollapseMode;
  const rawAutoCollapse = Number(raw.islandAutoCollapseSec);
  const islandAutoCollapseSec = Number.isFinite(rawAutoCollapse)
    ? Math.max(5, Math.min(120, Math.round(rawAutoCollapse)))
    : defaultFishingOverlaySettings.islandAutoCollapseSec;

  return {
    enabled: Boolean(raw.enabled),
    showMode,
    placementMode,
    position,
    ...(customX !== undefined ? { customX } : {}),
    ...(customY !== undefined ? { customY } : {}),
    ...(desktopCustomX !== undefined ? { desktopCustomX } : {}),
    ...(desktopCustomY !== undefined ? { desktopCustomY } : {}),
    collapsed: Boolean(raw.collapsed),
    clickThroughLocked: Boolean(raw.clickThroughLocked),
    antiCapture: raw.antiCapture !== false,
    opacity,
    uiMode,
    islandScene: raw.islandScene === 'fish' || raw.islandScene === 'insect' || raw.islandScene === 'shore'
      ? raw.islandScene : 'auto',
    islandTheme,
    islandCollapseMode,
    islandAutoCollapseSec,
    islandAutoExpandOnFishing: raw.islandAutoExpandOnFishing === true,
    islandRareCatchToast: raw.islandRareCatchToast !== false,
  };
}

export function normalizeWindowPinSettings(raw?: Partial<WindowPinSettings> | null): WindowPinSettings {
  if (!raw || typeof raw !== 'object') {
    return { ...defaultWindowPinSettings };
  }
  const rawOpacity = raw.opacity;
  const opacity = typeof rawOpacity === 'number' && Number.isFinite(rawOpacity)
    ? Math.max(40, Math.min(100, Math.round(rawOpacity)))
    : undefined;

  return {
    enabled: Boolean(raw.enabled),
    opacity,
    clickThrough:
      raw.clickThrough === undefined
        ? defaultWindowPinSettings.clickThrough
        : Boolean(raw.clickThrough),
  };
}

export function clampHdrBrightness(raw: unknown): number {
  const num = typeof raw === 'number' && Number.isFinite(raw) ? Math.round(raw) : 100;
  return Math.max(50, Math.min(150, num));
}

export async function syncHdrCaptureSettings(mode: HdrCaptureMode, brightness: number): Promise<void> {
  if (!isTauri()) return;
  await invoke('set_hdr_capture_settings', { mode, brightness: clampHdrBrightness(brightness) });
}

/** 将“最小化到托盘”设置同步到 Tauri 后端；非 Tauri 环境（WebUI）无托盘，直接跳过 */
export async function syncMinimizeToTray(enabled: boolean): Promise<void> {
  if (!isTauri()) return;
  await invoke('set_minimize_to_tray', { enabled });
}

export function createOverlayAndWindowSlice(set: AppStore['setState'], get: AppStore['getState']) {
  return {
    // 右侧面板折叠状态
    sidePanelExpanded: true,
    toggleSidePanelExpanded: () => {
      set((state) => ({ sidePanelExpanded: !state.sidePanelExpanded }));
      if (!isTauri()) patchWebUILayout({ sidePanelExpanded: get().sidePanelExpanded });
    },

    // 右侧面板宽度和折叠状态
    rightPanelWidth: 320,
    rightPanelCollapsed: false,
    setRightPanelWidth: (width) => {
      set({ rightPanelWidth: width });
      if (!isTauri()) patchWebUILayout({ rightPanelWidth: width });
    },
    setRightPanelCollapsed: (collapsed) => {
      set({ rightPanelCollapsed: collapsed });
      if (!isTauri()) patchWebUILayout({ rightPanelCollapsed: collapsed });
    },

    // 添加任务面板高度
    addTaskPanelHeight: defaultAddTaskPanelHeight,
    setAddTaskPanelHeight: (height) => {
      const clamped = clampAddTaskPanelHeight(height);
      set({ addTaskPanelHeight: clamped });
      if (!isTauri()) patchWebUILayout({ addTaskPanelHeight: clamped });
    },

    // 卡片展开状态
    connectionPanelExpanded: true,
    setConnectionPanelExpanded: (expanded) => {
      set({ connectionPanelExpanded: expanded });
      if (!isTauri()) patchWebUILayout({ connectionPanelExpanded: expanded });
    },

    // 窗口大小
    windowSize: defaultWindowSize,
    setWindowSize: (size) => {
      set({ windowSize: size });
      if (!isTauri()) patchWebUILayout({ windowSize: size });
    },

    // 窗口位置
    windowPosition: undefined,
    setWindowPosition: (position) => {
      set({ windowPosition: position });
      if (!isTauri()) patchWebUILayout({ windowPosition: position });
    },

    // 独立调试信息悬浮窗
    debugOverlay: { ...defaultDebugOverlaySettings },
    setDebugOverlay: (patch) =>
      set((state) => ({
        debugOverlay: normalizeDebugOverlaySettings({ ...state.debugOverlay, ...patch }),
      })),

    // 托盘设置
    minimizeToTray: false,
    setMinimizeToTray: async (enabled) => {
      set({ minimizeToTray: enabled });
      try {
        await syncMinimizeToTray(enabled);
      } catch (err) {
        loggers.app.error('设置托盘选项失败:', err);
      }
    },

    // 没有任务时断开游戏窗口
    releaseWindowWhenIdle: true,
    setReleaseWindowWhenIdle: (enabled) => set({ releaseWindowWhenIdle: enabled }),

    // Windows HDR 画面兼容设置（亮度与 auto<->force 热更新，无需重连）
    hdrCaptureMode: 'auto',
    hdrBrightness: 100,
    setHdrCaptureMode: (mode) => {
      const normalized = normalizeHdrCaptureMode(mode);
      set({ hdrCaptureMode: normalized });
      syncHdrCaptureSettings(normalized, get().hdrBrightness).catch((err) => {
        loggers.app.warn('更新 HDR 采集模式失败:', err);
      });
    },
    setHdrBrightness: (brightness) => {
      const clamped = clampHdrBrightness(brightness);
      set({ hdrBrightness: clamped });
      syncHdrCaptureSettings(get().hdrCaptureMode, clamped).catch((err) => {
        loggers.app.warn('更新 HDR 亮度补偿失败:', err);
      });
    },

    // 钓鱼数据悬浮窗设置
    fishingOverlay: { ...defaultFishingOverlaySettings },
    fishingOverlayPreview: false,
    fishingOverlayPreviewResetNonce: 0,
    setFishingOverlay: (patch) =>
      set((state) => {
        const next = normalizeFishingOverlaySettings({
          ...state.fishingOverlay,
          ...patch,
        });
        return {
          fishingOverlay: next,
          fishingOverlayPreview: next.enabled ? state.fishingOverlayPreview : false,
        };
      }),
    setFishingOverlayPreview: (preview) =>
      set((state) => ({
        fishingOverlayPreview: state.fishingOverlay.enabled && Boolean(preview),
      })),
    bumpFishingOverlayPreviewReset: () =>
      set((state) => ({
        fishingOverlayPreviewResetNonce: state.fishingOverlayPreviewResetNonce + 1,
      })),
    resetFishingOverlayPosition: () =>
      set((state) => ({
        fishingOverlay: normalizeFishingOverlaySettings({
          ...state.fishingOverlay,
          position: state.fishingOverlay.uiMode === 'dynamic-island' ? 'top-center' : 'top-right',
          ...(state.fishingOverlay.placementMode === 'desktop'
            ? { desktopCustomX: undefined, desktopCustomY: undefined }
            : { customX: undefined, customY: undefined }),
        }),
        fishingOverlayPreviewResetNonce: state.fishingOverlayPreviewResetNonce + 1,
      })),

    // 主窗口置顶（Pin）设置
    windowPin: { ...defaultWindowPinSettings },
    setWindowPin: (patch) =>
      set((state) => ({
        windowPin: normalizeWindowPinSettings({ ...state.windowPin, ...patch }),
      })),
  } satisfies Partial<AppState>;
}
