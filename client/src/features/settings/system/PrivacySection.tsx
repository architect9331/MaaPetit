import { useCallback, useState } from 'react';
import { useSettingMatch } from '@/features/settings/settingFilter';
import { useTranslation } from 'react-i18next';
import { ExternalLink, FileText, ShieldAlert, ShieldCheck } from 'lucide-react';
import clsx from 'clsx';
import { useAppStore } from '@/stores/appStore';
import { useShallow } from 'zustand/react/shallow';
import { isTelemetryBlockedByBuild } from '@/stores/telemetrySwitch';
import {
  LEGAL_PROTOCOLS,
  hasAcceptedRequiredLegal,
  hasValidTelemetryConsent,
  type LegalDocsPagePath,
} from '@/utils/legalProtocols';
import { buildDocsUrl, openDocsPage } from '@/utils/docsLinks';
import { isTauri, isWindowsOS } from '@/utils/paths';
import { SwitchButton } from '@/components/ui/FormControls';
import { HelpTip } from '@/components/ui/HelpTip';
import { TaskSettingsSection } from '@/features/settings/game/TaskSettingsSection';
import { LegalUpdateModal } from '@/components/LegalUpdateModal';

export function PrivacySection() {
  const show = useSettingMatch();
  const { t } = useTranslation();
  const {
    backendOS,
    fishingOverlay,
    setFishingOverlay,
    debugOverlay,
    setDebugOverlay,
    helpImproveSoftware,
    helpImproveUsageTelemetry,
    helpImproveCoastalSamples,
    setHelpImproveSoftware,
    setHelpImproveUsageTelemetry,
    setHelpImproveCoastalSamples,
    setAllHelpImprove,
    projectInterface,
    legalConsent,
    language,
  } = useAppStore(
    useShallow((state) => ({
      backendOS: state.backendOS,
      fishingOverlay: state.fishingOverlay,
      setFishingOverlay: state.setFishingOverlay,
      debugOverlay: state.debugOverlay,
      setDebugOverlay: state.setDebugOverlay,
      helpImproveSoftware: state.helpImproveSoftware,
      helpImproveUsageTelemetry: state.helpImproveUsageTelemetry,
      helpImproveCoastalSamples: state.helpImproveCoastalSamples,
      setHelpImproveSoftware: state.setHelpImproveSoftware,
      setHelpImproveUsageTelemetry: state.setHelpImproveUsageTelemetry,
      setHelpImproveCoastalSamples: state.setHelpImproveCoastalSamples,
      setAllHelpImprove: state.setAllHelpImprove,
      projectInterface: state.projectInterface,
      legalConsent: state.legalConsent,
      language: state.language,
    })),
  );

  const tauriRuntime = isTauri();
  const windowsHost = isWindowsOS(backendOS);
  const telemetryBlocked = isTelemetryBlockedByBuild(projectInterface);
  const consentValid = hasAcceptedRequiredLegal(legalConsent);
  const telemetryConsentValid = hasValidTelemetryConsent(legalConsent);
  const needsTelemetryReconfirmOnly = consentValid && !telemetryConsentValid && !telemetryBlocked;
  const telemetryDisabled = telemetryBlocked || !telemetryConsentValid;
  const [showTelemetryReconfirm, setShowTelemetryReconfirm] = useState(false);
  const anyTelemetryEnabled =
    !telemetryDisabled &&
    (helpImproveSoftware || helpImproveUsageTelemetry || helpImproveCoastalSamples);

  const privacyPolicyUrl = buildDocsUrl(LEGAL_PROTOCOLS.privacyPolicy.docsPath, language);
  const userAgreementUrl = buildDocsUrl(LEGAL_PROTOCOLS.userAgreement.docsPath, language);
  const riskDisclaimerUrl = buildDocsUrl(LEGAL_PROTOCOLS.riskDisclaimer.docsPath, language);

  const handleOpenDocs = useCallback(
    (e: React.MouseEvent<HTMLAnchorElement>, docsPath: LegalDocsPagePath) => {
      if (!isTauri()) return;
      e.preventDefault();
      void openDocsPage(docsPath, language);
    },
    [language],
  );

  const formattedConfirmedAt = (() => {
    if (!legalConsent?.confirmedAt) return null;
    const parsed = new Date(legalConsent.confirmedAt);
    return Number.isNaN(parsed.getTime()) ? legalConsent.confirmedAt : parsed.toLocaleString();
  })();

  const showScreenPrivacy =
    windowsHost &&
    show(
      'settings.cards.screenPrivacy',
      'TaskUidMask',
      'settings.overlayAntiCapture',
      'settings.debugOverlayAntiCapture',
    );

  return (
    <section id="section-privacy" className="space-y-4">
      <h2 className="text-base font-bold text-text-primary">{t('settings.nav.privacy')}</h2>

      {/* 隐私政策与法律协议入口及确认状态 */}
      <div
        id="card-legal-privacy"
        hidden={
          !show(
            'legal.cardTitle',
            'legal.docs.privacyPolicy',
            'legal.docs.userAgreement',
            'legal.docs.riskDisclaimer',
          )
        }
        className="mp-card"
      >
        <div className="mp-card-head flex items-center justify-between gap-3 flex-wrap">
          <div className="inline-flex items-center gap-1.5 min-w-0">
            <FileText className="w-4 h-4 text-accent shrink-0" aria-hidden="true" />
            <h3 className="mp-card-title">{t('legal.cardTitle')}</h3>
          </div>
          <span
            data-testid="legal-consent-status"
            className={clsx(
              'inline-flex items-center gap-1 text-xs font-medium',
              consentValid ? 'text-success' : 'text-warning',
            )}
          >
            {consentValid ? (
              <>
                <ShieldCheck className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>{t('legal.statusConfirmed')}</span>
              </>
            ) : (
              <>
                <ShieldAlert className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>{t('legal.statusPending')}</span>
              </>
            )}
          </span>
        </div>

        <div className="px-4 py-3 flex flex-col gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <a
              href={privacyPolicyUrl}
              target="_blank"
              rel="noopener noreferrer"
              data-testid="privacy-policy-docs-link"
              onClick={(e) => handleOpenDocs(e, LEGAL_PROTOCOLS.privacyPolicy.docsPath)}
              className="mp-btn mp-btn-sm mp-btn-primary inline-flex items-center gap-1.5"
            >
              <span>{t('legal.docs.privacyPolicy')}</span>
              <span className="text-xs font-mono opacity-85">
                v{LEGAL_PROTOCOLS.privacyPolicy.version} ({LEGAL_PROTOCOLS.privacyPolicy.revisedAt})
              </span>
              <ExternalLink className="w-3 h-3" aria-hidden="true" />
            </a>
            <a
              href={userAgreementUrl}
              target="_blank"
              rel="noopener noreferrer"
              data-testid="user-agreement-docs-link"
              onClick={(e) => handleOpenDocs(e, LEGAL_PROTOCOLS.userAgreement.docsPath)}
              className="mp-btn mp-btn-sm inline-flex items-center gap-1.5"
            >
              <span>{t('legal.docs.userAgreement')}</span>
              <ExternalLink className="w-3 h-3 opacity-70" aria-hidden="true" />
            </a>
            <a
              href={riskDisclaimerUrl}
              target="_blank"
              rel="noopener noreferrer"
              data-testid="risk-disclaimer-docs-link"
              onClick={(e) => handleOpenDocs(e, LEGAL_PROTOCOLS.riskDisclaimer.docsPath)}
              className="mp-btn mp-btn-sm inline-flex items-center gap-1.5"
            >
              <span>{t('legal.docs.riskDisclaimer')}</span>
              <ExternalLink className="w-3 h-3 opacity-70" aria-hidden="true" />
            </a>
          </div>
          {consentValid && formattedConfirmedAt ? (
            <p className="text-xs text-text-muted leading-relaxed">
              {t('legal.confirmedAtLabel', { time: formattedConfirmedAt })}
            </p>
          ) : (
            <p className="text-xs text-warning leading-relaxed">
              {t('legal.telemetryRequiresConsentHint')}
            </p>
          )}
        </div>
      </div>

      {/* 直播与录屏画面保护（UID 遮挡 + 悬浮窗防截屏） */}
      {windowsHost && (
        <div hidden={!showScreenPrivacy} id="card-screen-privacy" className="mp-card">
          <div className="mp-card-head">
            <h3 className="mp-card-title">{t('settings.cards.screenPrivacy')}</h3>
          </div>
          {/* UID 遮挡是后端配置，局域网 WebUI 也可控制，因此不放进仅桌面端遮罩 */}
          <div className="empty:hidden">
            <TaskSettingsSection
              sectionNames={['uid_cover']}
              embedded
              cardKey="settings.cards.screenPrivacy"
            />
          </div>
          {tauriRuntime && (
            <>
              <div
                hidden={!show('settings.cards.screenPrivacy', 'settings.overlayAntiCapture')}
                className="mp-set-row"
              >
                <div className="mp-set-row-left">
                  <div className="mp-set-row-label">
                    <span>{t('settings.overlayAntiCapture')}</span>
                    <HelpTip alwaysVisible content={t('settings.overlayAntiCaptureHint')} />
                  </div>
                </div>
                <div className="mp-set-row-right">
                  <SwitchButton
                    ariaLabel={t('settings.overlayAntiCapture')}
                    value={Boolean(fishingOverlay?.antiCapture)}
                    onChange={(v) => setFishingOverlay({ antiCapture: v })}
                  />
                </div>
              </div>

              <div
                hidden={!show('settings.cards.screenPrivacy', 'settings.debugOverlayAntiCapture')}
                className="mp-set-row"
              >
                <div className="mp-set-row-left">
                  <div className="mp-set-row-label">
                    <span>{t('settings.debugOverlayAntiCapture')}</span>
                    <HelpTip alwaysVisible content={t('settings.debugOverlayAntiCaptureHint')} />
                  </div>
                </div>
                <div className="mp-set-row-right">
                  <SwitchButton
                    ariaLabel={t('settings.debugOverlayAntiCapture')}
                    value={Boolean(debugOverlay?.antiCapture)}
                    onChange={(v) => setDebugOverlay({ antiCapture: v })}
                  />
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* 帮助改进软件（支持一键关闭全部，也可分项独立开关） */}
      <div
        id="card-telemetry"
        hidden={
          !show(
            'settings.helpImproveSoftware',
            'settings.helpImproveDiagnostics',
            'settings.helpImproveUsageTelemetry',
            'settings.helpImproveCoastalSamples',
          )
        }
        className="mp-card"
      >
        <div className="mp-card-head flex items-center justify-between gap-3">
          <div className="inline-flex items-center gap-1 min-w-0">
            <h3 className="mp-card-title">{t('settings.helpImproveSoftware')}</h3>
            <HelpTip
              alwaysVisible
              content={
                telemetryBlocked
                  ? t('settings.helpImproveSoftwareDisabledHint')
                  : !telemetryConsentValid
                    ? t('legal.telemetryRequiresConsentHint')
                    : t('settings.helpImproveCardHint')
              }
            />
          </div>
          {needsTelemetryReconfirmOnly && (
            <button
              type="button"
              data-testid="telemetry-reconfirm-button"
              onClick={() => setShowTelemetryReconfirm(true)}
              className="mp-btn mp-btn-sm mp-btn-primary shrink-0"
            >
              {t('legal.reconfirmTelemetryButton')}
            </button>
          )}
          {!telemetryDisabled && (
            <button
              type="button"
              onClick={() => setAllHelpImprove(!anyTelemetryEnabled)}
              className={clsx(
                'mp-btn mp-btn-sm shrink-0',
                anyTelemetryEnabled
                  ? 'mp-btn-ghost text-text-secondary hover:text-error'
                  : 'mp-btn-ghost text-accent',
              )}
            >
              {anyTelemetryEnabled
                ? t('settings.helpImproveDisableAll')
                : t('settings.helpImproveEnableAll')}
            </button>
          )}
        </div>

        <div
          hidden={!show('settings.helpImproveSoftware', 'settings.helpImproveDiagnostics')}
          className="mp-set-row"
        >
          <div className="mp-set-row-left">
            <div className="mp-set-row-label">
              <span>{t('settings.helpImproveDiagnostics')}</span>
            </div>
            <p className="text-xs text-text-muted mt-0.5 leading-relaxed">
              {t('settings.helpImproveDiagnosticsHint')}
            </p>
          </div>
          <div className="mp-set-row-right">
            <SwitchButton
              ariaLabel={t('settings.helpImproveDiagnostics')}
              value={telemetryDisabled ? false : helpImproveSoftware}
              disabled={telemetryDisabled}
              onChange={(v) => setHelpImproveSoftware(v)}
            />
          </div>
        </div>

        <div
          hidden={!show('settings.helpImproveSoftware', 'settings.helpImproveUsageTelemetry')}
          className="mp-set-row"
        >
          <div className="mp-set-row-left">
            <div className="mp-set-row-label">
              <span>{t('settings.helpImproveUsageTelemetry')}</span>
            </div>
            <p className="text-xs text-text-muted mt-0.5 leading-relaxed">
              {t('settings.helpImproveUsageTelemetryHint')}
            </p>
          </div>
          <div className="mp-set-row-right">
            <SwitchButton
              ariaLabel={t('settings.helpImproveUsageTelemetry')}
              value={telemetryDisabled ? false : helpImproveUsageTelemetry}
              disabled={telemetryDisabled}
              onChange={(v) => setHelpImproveUsageTelemetry(v)}
            />
          </div>
        </div>

        <div
          hidden={!show('settings.helpImproveSoftware', 'settings.helpImproveCoastalSamples')}
          className="mp-set-row"
        >
          <div className="mp-set-row-left">
            <div className="mp-set-row-label">
              <span>{t('settings.helpImproveCoastalSamples')}</span>
            </div>
            <p className="text-xs text-text-muted mt-0.5 leading-relaxed">
              {t('settings.helpImproveCoastalSamplesHint')}
            </p>
          </div>
          <div className="mp-set-row-right">
            <SwitchButton
              ariaLabel={t('settings.helpImproveCoastalSamples')}
              value={telemetryDisabled ? false : helpImproveCoastalSamples}
              disabled={telemetryDisabled}
              onChange={(v) => setHelpImproveCoastalSamples(v)}
            />
          </div>
        </div>
      </div>
      {showTelemetryReconfirm && (
        <LegalUpdateModal dismissible onClose={() => setShowTelemetryReconfirm(false)} />
      )}
    </section>
  );
}
