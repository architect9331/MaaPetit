import { useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { ExternalLink, FileText, ShieldCheck } from 'lucide-react';
import clsx from 'clsx';
import {
  LEGAL_PROTOCOL_LIST,
  LEGAL_PROTOCOLS,
  getPendingLegalUpdates,
  type LegalDocsPagePath,
  type PendingLegalUpdates,
} from '@/utils/legalProtocols';
import type { TelemetryChoices } from '@/flows/legalConsentFlow';
import type { LegalConsentRecord } from '@/types/config';
import { buildDocsUrl, openDocsPage } from '@/utils/docsLinks';
import { isTauri } from '@/utils/paths';

interface LegalConsentPanelProps {
  mode: 'initial' | 'update';
  currentConsent?: LegalConsentRecord;
  pendingUpdates?: PendingLegalUpdates;
  language: string;
  telemetryBlocked: boolean;
  needsAgreementConsent?: boolean;
  needsPrivacyReadConfirm?: boolean;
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
  pendingUpdates,
  language,
  telemetryBlocked,
  needsAgreementConsent = true,
  needsPrivacyReadConfirm = true,
  acceptedAgreements,
  onAcceptedAgreementsChange,
  readPrivacyPolicy,
  onReadPrivacyPolicyChange,
  telemetryChoices,
  onTelemetryChoicesChange,
}: LegalConsentPanelProps) {
  const { t } = useTranslation();
  const pending = useMemo(
    () => (mode === 'update' ? (pendingUpdates ?? getPendingLegalUpdates(currentConsent)) : null),
    [mode, pendingUpdates, currentConsent],
  );
  const pendingReleases = pending?.releases ?? [];
  const fallbackChangedDocs =
    mode === 'update' && pendingReleases.length === 0 ? (pending?.changedDocs ?? []) : [];

  const handleOpenDoc = useCallback(
    (e: React.MouseEvent<HTMLAnchorElement>, docsPath: LegalDocsPagePath) => {
      if (!isTauri()) return;
      e.preventDefault();
      void openDocsPage(docsPath, language);
    },
    [language],
  );

  const toggleTelemetry = (key: keyof TelemetryChoices, checked: boolean) => {
    onTelemetryChoicesChange({ ...telemetryChoices, [key]: checked });
  };

  return (
    <div className="flex flex-col gap-3">
      {/* 协议更新摘要（仅更新确认模式展示；若无对应更新摘要则按变更文档列表兜底） */}
      {mode === 'update' && (pendingReleases.length > 0 || fallbackChangedDocs.length > 0) && (
        <div
          data-testid="legal-update-summary"
          className="rounded-lg border border-warning/30 bg-warning/10 px-3.5 py-2.5 flex flex-col gap-1.5"
        >
          <div className="text-xs font-semibold text-text-primary flex items-center gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5 text-warning shrink-0" aria-hidden="true" />
            <span>{t('legal.changeSummaryTitle')}</span>
          </div>
          <ul className="list-disc pl-4 space-y-1 text-xs text-text-secondary leading-relaxed">
            {pendingReleases.length > 0
              ? pendingReleases.map((item) => (
                  <li key={`${item.docId}-${item.version}-${item.revisedAt}`}>
                    <span className="font-mono text-text-muted mr-1.5">[{item.revisedAt}]</span>
                    <span>{t(item.summaryKey)}</span>
                  </li>
                ))
              : fallbackChangedDocs.map((docId) => {
                  const spec = LEGAL_PROTOCOLS[docId];
                  return (
                    <li key={`${spec.id}-${spec.version}-${spec.revisedAt}`}>
                      <span className="font-mono text-text-muted mr-1.5">[{spec.revisedAt}]</span>
                      <span>
                        {t(spec.titleKey)} v{spec.version}
                      </span>
                    </li>
                  );
                })}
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
                onClick={(e) => handleOpenDoc(e, spec.docsPath)}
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
      {(needsAgreementConsent || needsPrivacyReadConfirm) && (
        <div className="rounded-lg border border-border bg-bg-primary px-3.5 py-3 flex flex-col gap-2.5">
          <div className="text-xs font-semibold text-text-primary">
            {t('legal.requiredSectionTitle')}
          </div>
          {needsAgreementConsent && (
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
          )}
          {needsPrivacyReadConfirm && (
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
          )}
        </div>
      )}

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
