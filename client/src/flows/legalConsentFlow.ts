import { exit } from '@tauri-apps/plugin-process';
import i18n, { getInterfaceLangKey } from '@/i18n';
import { useAppStore, flushSaveConfigAsync } from '@/stores/appStore';
import { setTelemetryEnabled } from '@/stores/telemetrySwitch';
import { initializeExploration } from '@/services/explorationService';
import { SETUP_VERSION, hasAcceptedRequiredLegal } from '@/utils/legalProtocols';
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

function isConfigPersistenceAvailable(
  state: ReturnType<typeof useAppStore.getState>,
): boolean {
  return Boolean(
    state.configPersistenceReady &&
      state.projectInterface?.name &&
      (!isTauri() || (state.dataPath && state.dataPath !== '.')),
  );
}

/**
 * 持久化当前版本的法律协议确认结果，并在写入配置完成后同步 Rust 遥测与探索后台服务。
 * 桌面端与 Web 端均先等待 flushSaveConfigAsync 完成，失败时回滚状态；
 * 桌面端随后同步 Rust 遥测开关与探索后台服务，避免读取到旧的未确认状态。
 */
export async function commitLegalConsentAndSync(choices: TelemetryChoices): Promise<boolean> {
  const store = useAppStore.getState();
  if (!isConfigPersistenceAvailable(store)) {
    loggers.ui.warn('配置持久化尚未就绪，跳过法律协议确认落盘');
    return false;
  }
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
  ensureInitialInstancesIfNeeded();
  return true;
}

/**
 * 在首次引导与法律协议均满足后，为老用户升级补建预设页签或为无实例状态创建默认实例。
 * 供启动流程与协议确认成功后共同调用，避免启动期被法律门控跳过后需要重启才恢复。
 */
export function ensureInitialInstancesIfNeeded(): void {
  const storeState = useAppStore.getState();
  const currentInstances = storeState.instances;
  const presets = storeState.projectInterface?.preset;
  const waitingForFirstRunWizard =
    storeState.setupVersion < SETUP_VERSION &&
    !storeState.onboardingCompleted &&
    currentInstances.length === 0;
  const waitingForLegalConsent = !hasAcceptedRequiredLegal(storeState.legalConsent);

  if (waitingForFirstRunWizard || waitingForLegalConsent) {
    return;
  }

  if (presets && presets.length > 0 && !storeState.presetInitialized) {
    const langKey = getInterfaceLangKey(storeState.language);
    let firstInstanceId: string | null = null;
    for (const preset of presets) {
      const label = storeState.resolveI18nText(preset.label, langKey) || preset.name;
      const instanceId = storeState.createInstance(label, true, { blank: true });
      storeState.applyPreset(instanceId, preset.name);
      if (!firstInstanceId) firstInstanceId = instanceId;
    }
    if (firstInstanceId) storeState.setActiveInstance(firstInstanceId);
    storeState.setPresetInitialized(true);
  } else if (currentInstances.length === 0) {
    storeState.createInstance(i18n.t('instance.defaultName'));
  }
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
