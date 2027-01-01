import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { useAppStore } from '@/stores/appStore';
import { DialogFrame } from '@/components/ui/DialogFrame';
import { isTauri } from '@/utils/paths';
import {
  DEFAULT_TELEMETRY_CHOICES,
  LegalConsentPanel,
  commitLegalConsentAndSync,
  exitApplicationOnLegalReject,
  useIsTelemetryBlocked,
  type TelemetryChoices,
} from './LegalConsentPanel';

export function LegalUpdateModal() {
  const { t } = useTranslation();
  const language = useAppStore((state) => state.language);
  const legalConsent = useAppStore((state) => state.legalConsent);
  const telemetryBlocked = useIsTelemetryBlocked();

  const [acceptedAgreements, setAcceptedAgreements] = useState(false);
  const [readPrivacyPolicy, setReadPrivacyPolicy] = useState(false);
  const [telemetryChoices, setTelemetryChoices] = useState<TelemetryChoices>(
    DEFAULT_TELEMETRY_CHOICES,
  );
  const [submitting, setSubmitting] = useState(false);

  const canConfirm = acceptedAgreements && readPrivacyPolicy && !submitting;

  const handleConfirm = useCallback(async () => {
    if (!canConfirm) return;
    setSubmitting(true);
    try {
      const saved = await commitLegalConsentAndSync(telemetryChoices);
      if (!saved) {
        toast.error(t('common.saveFailed'));
      }
    } finally {
      setSubmitting(false);
    }
  }, [canConfirm, telemetryChoices]);

  const handleReject = useCallback(async () => {
    if (isTauri()) {
      await exitApplicationOnLegalReject();
      return;
    }
    toast.warning(t('legal.rejectWebHint'));
  }, [t]);

  return (
    <DialogFrame
      open
      onClose={() => {}}
      busy={submitting}
      closeOnBackdrop={false}
      hideCloseButton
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
            {isTauri() ? t('legal.rejectAndExit') : t('legal.rejectButton')}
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
        language={language}
        telemetryBlocked={telemetryBlocked}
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
