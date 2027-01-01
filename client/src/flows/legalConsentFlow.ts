import { exit } from '@tauri-apps/plugin-process';
import { useAppStore, flushSaveConfigAsync } from '@/stores/appStore';
import { setTelemetryEnabled } from '@/stores/telemetrySwitch';
import { initializeExploration } from '@/services/explorationService';
import { flushFileLogs, loggers } from '@/utils/logger';
import { isTauri } from '@/utils/paths';

export interface TelemetryChoices {
  diagnostics: boolean;
  usageTelemetry: boolean;
  coastalSamples: boolean;
}

export const DEFAULT_TELEMETRY_CHOICES: TelemetryChoices = {
  diagnostics: false,
  usageTelemetry: false,
  coastalSamples: false,
};

/**
 * 持久化当前版本的法律协议确认结果，并在写入配置完成后同步 Rust 遥测与探索后台服务。
 * 桌面端与 Web 端均先等待 flushSaveConfigAsync 完成，失败时回滚状态；
 * 桌面端随后同步 Rust 遥测开关与探索后台服务，避免读取到旧的未确认状态。
 */
export async function commitLegalConsentAndSync(choices: TelemetryChoices): Promise<boolean> {
  const store = useAppStore.getState();
  const prev = {
    legalConsent: store.legalConsent,
    helpImproveSoftware: store.helpImproveSoftware,
    helpImproveUsageTelemetry: store.helpImproveUsageTelemetry,
    helpImproveCoastalSamples: store.helpImproveCoastalSamples,
  };
  store.confirmLegalConsent(choices);
  try {
    await flushSaveConfigAsync();
  } catch (err) {
    loggers.ui.warn('持久化法律协议确认状态失败:', err);
    useAppStore.setState(prev);
    return false;
  }
  if (isTauri()) {
    const after = useAppStore.getState();
    setTelemetryEnabled(after.helpImproveSoftware, false, { immediate: true });
    if (after.explorationEnabled) {
      initializeExploration(true);
    }
  }
  return true;
}

/** 拒绝必选协议时，在桌面端刷盘日志并退出程序。 */
export async function exitApplicationOnLegalReject(): Promise<void> {
  if (!isTauri()) return;
  try {
    await flushFileLogs(1500);
  } catch {
    // 忽略退出前日志刷盘失败
  }
  await exit(0);
}
