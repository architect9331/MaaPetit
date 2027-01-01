import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { ExternalLink, FileText, ShieldCheck } from 'lucide-react';
import clsx from 'clsx';
import { openUrl } from '@tauri-apps/plugin-opener';
import { exit } from '@tauri-apps/plugin-process';
import { useAppStore, flushSaveConfigAsync } from '@/stores/appStore';
import { isTelemetryBlockedByBuild, setTelemetryEnabled } from '@/stores/telemetrySwitch';
import { initializeExploration } from '@/services/explorationService';
import {
  LEGAL_PROTOCOL_LIST,
  getPendingLegalUpdates,
} from '@/constants/legalProtocols';
import type { LegalConsentRecord } from '@/types/config';
import { buildDocsUrl } from '@/utils/docsLinks';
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
 * 必须先等待 flushSaveConfigAsync 完成，避免 Rust 侧 telemetry_set_enabled 读取到旧的未确认状态。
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
  if (isTauri()) {
    try {
      await flushSaveConfigAsync();
    } catch (err) {
      loggers.ui.warn('持久化法律协议确认状态失败:', err);
      useAppStore.setState(prev);
      return false;
    }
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

interface LegalConsentPanelProps {
  mode: 'initial' | 'update';
  currentConsent?: LegalConsentRecord;
  language: string;
  telemetryBlocked: boolean;
  acceptedAgreements: boolean;
  onAcceptedAgreementsChange: (checked: boolean) => void;
  readPrivacyPolicy: boolean;
  onReadPrivacyPolicyChange: (checked: boolean) => void;
  telemetryChoices: TelemetryChoices;
  onTelemetryChoicesChange: (next: TelemetryChoices) => void;
}

export function LegalConsentPanel({
  mode,
  currentConsent,
  language,
  telemetryBlocked,
  acceptedAgreements,
  onAcceptedAgreementsChange,
  readPrivacyPolicy,
  onReadPrivacyPolicyChange,
  telemetryChoices,
  onTelemetryChoicesChange,
}: LegalConsentPanelProps) {
  const { t } = useTranslation();
  const pendingReleases = mode === 'update' ? getPendingLegalUpdates(currentConsent).releases : [];

  const handleOpenDoc = useCallback(
    (e: React.MouseEvent<HTMLAnchorElement>, url: string) => {
      if (!isTauri()) return;
      e.preventDefault();
      openUrl(url).catch((err) => {
        loggers.ui.error('打开法律协议链接失败:', err);
      });
    },
    [],
  );

  const toggleTelemetry = (key: keyof TelemetryChoices, checked: boolean) => {
    onTelemetryChoicesChange({ ...telemetryChoices, [key]: checked });
  };

  return (
    <div className="flex flex-col gap-3">
      {/* 协议更新摘要（仅更新确认模式展示） */}
      {mode === 'update' && pendingReleases.length > 0 && (
        <div
          data-testid="legal-update-summary"
          className="rounded-lg border border-warning/30 bg-warning/10 px-3.5 py-2.5 flex flex-col gap-1.5"
        >
          <div className="text-xs font-semibold text-text-primary flex items-center gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5 text-warning shrink-0" aria-hidden="true" />
            <span>{t('legal.changeSummaryTitle')}</span>
          </div>
          <ul className="list-disc pl-4 space-y-1 text-xs text-text-secondary leading-relaxed">
            {pendingReleases.map((item) => (
              <li key={`${item.docId}-${item.version}-${item.revisedAt}`}>
                <span className="font-mono text-text-muted mr-1.5">[{item.revisedAt}]</span>
                <span>{t(item.summaryKey)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* 三份正式法律文档入口 */}
      <div className="rounded-lg border border-border bg-bg-secondary px-3.5 py-2.5 flex flex-col gap-2">
        <div className="text-xs font-semibold text-text-primary flex items-center gap-1.5">
          <FileText className="w-3.5 h-3.5 text-accent shrink-0" aria-hidden="true" />
          <span>{t('legal.documentsTitle')}</span>
        </div>
        <div className="flex flex-wrap gap-2">
          {LEGAL_PROTOCOL_LIST.map((spec) => {
            const url = buildDocsUrl(spec.docsPath, language);
            return (
              <a
                key={spec.id}
                href={url}
                target="_blank"
                rel="noopener noreferrer"
                data-testid={`legal-doc-link-${spec.id}`}
                onClick={(e) => handleOpenDoc(e, url)}
                className="mp-btn mp-btn-sm inline-flex items-center gap-1.5"
              >
                <span>{t(spec.titleKey)}</span>
                <span className="text-xs font-mono text-text-muted">
                  v{spec.version} · {spec.revisedAt}
                </span>
                <ExternalLink className="w-3 h-3 opacity-70" aria-hidden="true" />
              </a>
            );
          })}
        </div>
      </div>

      {/* 必选确认项 */}
      <div className="rounded-lg border border-border bg-bg-primary px-3.5 py-3 flex flex-col gap-2.5">
        <div className="text-xs font-semibold text-text-primary">
          {t('legal.requiredSectionTitle')}
        </div>
        <label className="flex items-start gap-2.5 cursor-pointer text-xs text-text-primary select-none leading-relaxed">
          <input
            type="checkbox"
            data-testid="legal-checkbox-agreements"
            checked={acceptedAgreements}
            onChange={(e) => onAcceptedAgreementsChange(e.target.checked)}
            className="mt-0.5 h-4 w-4 rounded cursor-pointer shrink-0"
          />
          <span>{t('legal.acceptAgreementsLabel')}</span>
        </label>
        <label className="flex items-start gap-2.5 cursor-pointer text-xs text-text-primary select-none leading-relaxed">
          <input
            type="checkbox"
            data-testid="legal-checkbox-privacy"
            checked={readPrivacyPolicy}
            onChange={(e) => onReadPrivacyPolicyChange(e.target.checked)}
            className="mt-0.5 h-4 w-4 rounded cursor-pointer shrink-0"
          />
          <span>{t('legal.readPrivacyPolicyLabel')}</span>
        </label>
      </div>

      {/* 可选数据收集项（严格默认关闭，独立勾选） */}
      <div className="rounded-lg border border-border bg-bg-primary px-3.5 py-3 flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <span className="text-xs font-semibold text-text-primary">
            {t('legal.optionalTelemetryTitle')}
          </span>
          <span className="text-xs text-text-muted">
            {telemetryBlocked
              ? t('settings.helpImproveSoftwareDisabledHint')
              : t('legal.optionalTelemetryDefaultOffHint')}
          </span>
        </div>

        <label
          className={clsx(
            'flex items-start gap-2.5 text-xs select-none leading-relaxed',
            telemetryBlocked ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer',
          )}
        >
          <input
            type="checkbox"
            data-testid="legal-telemetry-diagnostics"
            checked={!telemetryBlocked && telemetryChoices.diagnostics}
            disabled={telemetryBlocked}
            onChange={(e) => toggleTelemetry('diagnostics', e.target.checked)}
            className="mt-0.5 h-4 w-4 rounded shrink-0"
          />
          <span className="min-w-0">
            <span className="font-medium text-text-primary">
              {t('settings.helpImproveDiagnostics')}
            </span>
            <span className="block text-xs text-text-muted mt-0.5">
              {t('legal.telemetryDiagnosticsDetail')}
            </span>
          </span>
        </label>

        <label
          className={clsx(
            'flex items-start gap-2.5 text-xs select-none leading-relaxed',
            telemetryBlocked ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer',
          )}
        >
          <input
            type="checkbox"
            data-testid="legal-telemetry-usage"
            checked={!telemetryBlocked && telemetryChoices.usageTelemetry}
            disabled={telemetryBlocked}
            onChange={(e) => toggleTelemetry('usageTelemetry', e.target.checked)}
            className="mt-0.5 h-4 w-4 rounded shrink-0"
          />
          <span className="min-w-0">
            <span className="font-medium text-text-primary">
              {t('settings.helpImproveUsageTelemetry')}
            </span>
            <span className="block text-xs text-text-muted mt-0.5">
              {t('legal.telemetryUsageDetail')}
            </span>
          </span>
        </label>

        <label
          className={clsx(
            'flex items-start gap-2.5 text-xs select-none leading-relaxed',
            telemetryBlocked ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer',
          )}
        >
          <input
            type="checkbox"
            data-testid="legal-telemetry-coastal"
            checked={!telemetryBlocked && telemetryChoices.coastalSamples}
            disabled={telemetryBlocked}
            onChange={(e) => toggleTelemetry('coastalSamples', e.target.checked)}
            className="mt-0.5 h-4 w-4 rounded shrink-0"
          />
          <span className="min-w-0">
            <span className="font-medium text-text-primary">
              {t('settings.helpImproveCoastalSamples')}
            </span>
            <span className="block text-xs text-text-muted mt-0.5">
              {t('legal.telemetryCoastalDetail')}
            </span>
          </span>
        </label>
      </div>
    </div>
  );
}

export function useIsTelemetryBlocked(): boolean {
  const projectInterface = useAppStore((state) => state.projectInterface);
  return isTelemetryBlockedByBuild(projectInterface);
}
