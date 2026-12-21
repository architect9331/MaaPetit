import type { AppState } from '../types';
import type { AppStore } from './storeTypes';

/** 低于该速度（字节/秒）视为慢速下载 */
const SLOW_DOWNLOAD_SPEED_BPS = 1024 * 1024;

/** 慢速需要持续这么久才认定为「确实慢」，避免下载刚开始时误报 */
export const SLOW_DOWNLOAD_DURATION_MS = 5000;

export function createUpdateSlice(set: AppStore['setState']) {
  return {
    // 更新检查状态
    updateInfo: null,
    updateCheckLoading: false,
    showUpdateDialog: false,
    setUpdateInfo: (info) => set({ updateInfo: info }),
    setUpdateCheckLoading: (loading) => set({ updateCheckLoading: loading }),
    setShowUpdateDialog: (show) => set({ showUpdateDialog: show }),

    // 下载状态
    downloadStatus: 'idle',
    downloadProgress: null,
    downloadSavePath: null,
    downloadError: null,
    slowDownloadSince: null,
    // 每次状态变化都重置慢速计时：'downloading' 表示新一轮下载开始，其余状态表示下载已结束
    setDownloadStatus: (status) =>
      set((state) => ({
        downloadStatus: status,
        slowDownloadSince: null,
        downloadError: status === 'failed' ? state.downloadError : null,
      })),
    // 要求 downloadedSize > 0 才起算：下载开始前先写入的那条 speed 为 0 的占位进度，
    // 以及 Rust 建连/重定向期间（进度事件还没开始推送）都不应计入慢速时长
    setDownloadProgress: (progress) =>
      set((state) => ({
        downloadProgress: progress,
        slowDownloadSince:
          progress && progress.downloadedSize > 0 && progress.speed < SLOW_DOWNLOAD_SPEED_BPS
            ? (state.slowDownloadSince ?? Date.now())
            : null,
      })),
    setDownloadSavePath: (path) => set({ downloadSavePath: path }),
    setDownloadError: (error) => set({ downloadError: error }),
    resetDownloadState: () =>
      set({
        downloadStatus: 'idle',
        downloadProgress: null,
        downloadSavePath: null,
        downloadError: null,
        slowDownloadSince: null,
        installError: null,
        installFallbackDir: null,
      }),

    // 安装状态
    showInstallConfirmModal: false,
    installStatus: 'idle',
    installError: null,
    installFallbackDir: null,
    justUpdatedInfo: null,
    setShowInstallConfirmModal: (show) =>
      set({
        showInstallConfirmModal: show,
        // 打开模态框时自动关闭更新气泡
        ...(show && { showUpdateDialog: false }),
      }),
    setInstallStatus: (status) => set({ installStatus: status }),
    setInstallError: (error) => set({ installError: error }),
    setInstallFallbackDir: (dir) => set({ installFallbackDir: dir }),
    setJustUpdatedInfo: (info) => set({ justUpdatedInfo: info }),
    autoInstallPending: false,
    setAutoInstallPending: (pending) => set({ autoInstallPending: pending }),
    resetInstallState: () =>
      set({
        installStatus: 'idle',
        installError: null,
        installFallbackDir: null,
        autoInstallPending: false,
      }),
  } satisfies Partial<AppState>;
}
