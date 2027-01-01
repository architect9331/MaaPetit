import { exit } from '@tauri-apps/plugin-process';
import i18n, { getInterfaceLangKey } from '@/i18n';
import { useAppStore, canPersistConfig, flushSaveConfigAsync } from '@/stores/appStore';
import { setTelemetryEnabled } from '@/stores/telemetrySwitch';
import { initializeExploration } from '@/services/explorationService';
import { resolveContent } from '@/services/contentResolver';
import { SETUP_VERSION, hasAcceptedRequiredLegal } from '@/utils/legalProtocols';
import { computeWelcomeHash } from '@/utils/welcomeHash';
import { flushFileLogs, loggers } from '@/utils/logger';
import { isTauri } from '@/utils/paths';

export interface TelemetryChoices {
  diagnostics: boolean;
  usageTelemetry: boolean;
  coastalSamples: boolean;
}

export interface CommitLegalConsentOptions {
  /**
   * 写盘期间置位全局 legalConsentSaving，防止全局协议更新弹窗在刷盘完成前短暂卸载。
   * 从「隐私与保护」局部打开的可关闭重确认弹窗及首次引导应传 false，避免叠出第二个全局弹窗。
   */
  keepGlobalModal?: boolean;
  /** 同步写入已展示的欢迎说明摘要，避免确认协议后紧接着重复弹出欢迎/免责弹窗。 */
  welcomeShownHash?: string;
  /** 首次引导完成时在协议落盘成功后同步推进并刷盘 setupVersion，避免失败时误推进或依赖防抖保存。 */
  setupVersion?: number;
}

export const DEFAULT_TELEMETRY_CHOICES: TelemetryChoices = {
  diagnostics: false,
  usageTelemetry: false,
  coastalSamples: false,
};

/** 解析当前语言下的欢迎说明并计算摘要，加载失败时返回 undefined 不阻断确认流程。 */
export async function resolveCurrentWelcomeHash(): Promise<string | undefined> {
  const { projectInterface, interfaceTranslations, basePath, language } = useAppStore.getState();
  const welcome = projectInterface?.welcome;
  if (!welcome) return undefined;
  const langKey = getInterfaceLangKey(language);
  try {
    const resolved = await resolveContent(welcome, {
      translations: interfaceTranslations[langKey],
      basePath,
    });
    return resolved ? computeWelcomeHash(resolved) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 持久化当前版本的法律协议确认结果，并在写入配置完成后同步 Rust 遥测与探索后台服务。
 * 桌面端与 Web 端均先等待 flushSaveConfigAsync 完成，失败时回滚状态；
 * 全局协议更新弹窗写盘期间置位 legalConsentSaving 防止弹窗短暂卸载丢失用户勾选；
 * 桌面端随后同步 Rust 遥测开关与探索后台服务，避免读取到旧的未确认状态。
 */
export async function commitLegalConsentAndSync(
  choices: TelemetryChoices,
  options?: CommitLegalConsentOptions,
): Promise<boolean> {
  const store = useAppStore.getState();
  if (!canPersistConfig(store)) {
    loggers.ui.warn('配置持久化尚未就绪，跳过法律协议确认落盘');
    return false;
  }
  const keepGlobalModal = options?.keepGlobalModal ?? true;
  const prev: {
    legalConsent: typeof store.legalConsent;
    helpImproveSoftware: boolean;
    helpImproveUsageTelemetry: boolean;
    helpImproveCoastalSamples: boolean;
    welcomeShownHash?: string;
  } = {
    legalConsent: store.legalConsent,
    helpImproveSoftware: store.helpImproveSoftware,
    helpImproveUsageTelemetry: store.helpImproveUsageTelemetry,
    helpImproveCoastalSamples: store.helpImproveCoastalSamples,
  };
  if (options?.welcomeShownHash !== undefined) {
    prev.welcomeShownHash = store.welcomeShownHash;
  }
  if (keepGlobalModal) {
    useAppStore.setState({ legalConsentSaving: true });
  }
  store.confirmLegalConsent(choices);
  if (options?.welcomeShownHash !== undefined) {
    store.setWelcomeShownHash(options.welcomeShownHash);
  }
  try {
    await flushSaveConfigAsync();
  } catch (err) {
    loggers.ui.warn('持久化法律协议确认状态失败:', err);
    useAppStore.setState(keepGlobalModal ? { ...prev, legalConsentSaving: false } : prev);
    return false;
  }
  if (keepGlobalModal) {
    useAppStore.setState({ legalConsentSaving: false });
  }
  if (options?.setupVersion !== undefined && useAppStore.getState().setupVersion < options.setupVersion) {
    useAppStore.getState().setSetupVersion(options.setupVersion);
    try {
      await flushSaveConfigAsync();
    } catch (err) {
      loggers.ui.warn('持久化首次引导版本失败:', err);
    }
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
