import { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { useAppStore } from '@/stores/appStore';
import { isTelemetryBlockedByBuild } from '@/stores/telemetrySwitch';
import { DialogFrame } from '@/components/ui/DialogFrame';
import { getPendingLegalUpdates } from '@/utils/legalProtocols';
import { isTauri } from '@/utils/paths';
import {
  DEFAULT_TELEMETRY_CHOICES,
  commitLegalConsentAndSync,
  exitApplicationOnLegalReject,
  resolveCurrentWelcomeHash,
  type TelemetryChoices,
} from '@/flows/legalConsentFlow';
import { LegalConsentPanel } from './LegalConsentPanel';

export interface LegalUpdateModalProps {
  /** 从「隐私与保护」手动发起的可选遥测重确认模式：允许取消关闭，不阻断核心功能。 */
  dismissible?: boolean;
  onClose?: () => void;
}

export function LegalUpdateModal({ dismissible = false, onClose }: LegalUpdateModalProps = {}) {
  const { t } = useTranslation();
  const language = useAppStore((state) => state.language);
  const legalConsent = useAppStore((state) => state.legalConsent);
  const helpImproveSoftware = useAppStore((state) => state.helpImproveSoftware);
  const helpImproveUsageTelemetry = useAppStore((state) => state.helpImproveUsageTelemetry);
  const helpImproveCoastalSamples = useAppStore((state) => state.helpImproveCoastalSamples);
  const telemetryBlocked = useAppStore((state) => isTelemetryBlockedByBuild(state.projectInterface));
  const pending = useMemo(() => getPendingLegalUpdates(legalConsent), [legalConsent]);

  const [acceptedAgreements, setAcceptedAgreements] = useState(false);
  const [readPrivacyPolicy, setReadPrivacyPolicy] = useState(false);
  const [telemetryChoices, setTelemetryChoices] = useState<TelemetryChoices>(() =>
    pending.needsTelemetryReconfirm
      ? { ...DEFAULT_TELEMETRY_CHOICES }
      : {
          diagnostics: helpImproveSoftware,
          usageTelemetry: helpImproveUsageTelemetry,
          coastalSamples: helpImproveCoastalSamples,
        },
  );
  const [submitting, setSubmitting] = useState(false);

  const canConfirm =
    (!pending.needsAgreementConsent || acceptedAgreements) &&
    (!pending.needsPrivacyReadConfirm || readPrivacyPolicy) &&
    !submitting;

  const handleConfirm = useCallback(async () => {
    if (!canConfirm) return;
    setSubmitting(true);
    try {
      const welcomeShownHash = dismissible ? undefined : await resolveCurrentWelcomeHash();
      const saved = await commitLegalConsentAndSync(telemetryChoices, {
        keepGlobalModal: !dismissible,
        welcomeShownHash,
      });
      if (!saved) {
        toast.error(t('common.deviceSaveFailed'));
      } else {
        onClose?.();
      }
    } finally {
      setSubmitting(false);
    }
  }, [canConfirm, dismissible, onClose, t, telemetryChoices]);

  const handleReject = useCallback(async () => {
    if (dismissible && onClose) {
      onClose();
      return;
    }
    if (isTauri()) {
      await exitApplicationOnLegalReject();
      return;
    }
    toast.warning(t('legal.rejectWebHint'));
  }, [dismissible, onClose, t]);

  return (
    <DialogFrame
      open
      onClose={dismissible && onClose ? onClose : () => {}}
      busy={submitting}
      closeOnBackdrop={dismissible}
      hideCloseButton={!dismissible}
      width={620}
      testId="legal-update-modal"
      title={t('legal.updateModalTitle')}
      description={t('legal.updateModalDescription')}
      footer={
        <div className="flex items-center justify-between gap-2 w-full">
          <button
            type="button"
            data-testid="legal-reject-button"
            disabled={submitting}
            onClick={() => void handleReject()}
            className="mp-btn mp-btn-sm mp-btn-ghost text-text-secondary hover:text-error"
          >
            {dismissible
              ? t('common.cancel')
              : isTauri()
                ? t('legal.rejectAndExit')
                : t('legal.rejectButton')}
          </button>
          <button
            type="button"
            data-testid="legal-confirm-button"
            disabled={!canConfirm}
            onClick={() => void handleConfirm()}
            className="mp-btn mp-btn-sm mp-btn-primary px-5"
          >
            {t('legal.confirmAndContinue')}
          </button>
        </div>
      }
    >
      <LegalConsentPanel
        mode="update"
        currentConsent={legalConsent}
        pendingUpdates={pending}
        language={language}
        telemetryBlocked={telemetryBlocked}
        needsAgreementConsent={pending.needsAgreementConsent}
        needsPrivacyReadConfirm={pending.needsPrivacyReadConfirm}
        acceptedAgreements={acceptedAgreements}
        onAcceptedAgreementsChange={setAcceptedAgreements}
        readPrivacyPolicy={readPrivacyPolicy}
        onReadPrivacyPolicyChange={setReadPrivacyPolicy}
        telemetryChoices={telemetryChoices}
        onTelemetryChoicesChange={setTelemetryChoices}
      />
    </DialogFrame>
  );
}
