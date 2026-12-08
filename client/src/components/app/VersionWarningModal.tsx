import { useTranslation } from 'react-i18next';
import { AlertCircle } from 'lucide-react';
import { DialogFrame } from '@/components/ui/DialogFrame';

interface VersionWarningModalProps {
  current: string;
  minimum: string;
  onClose: () => void;
}

export function VersionWarningModal({ current, minimum, onClose }: VersionWarningModalProps) {
  const { t } = useTranslation();

  return (
    <DialogFrame
      open
      onClose={onClose}
      width={440}
      closeLabel={t('common.close')}
      title={
        <span className="inline-flex items-center gap-2">
          <AlertCircle className="w-4 h-4 text-warning shrink-0" />
          <span>{t('versionWarning.title')}</span>
        </span>
      }
      footer={
        <button type="button" onClick={onClose} className="mp-btn mp-btn-sm mp-btn-primary">
          {t('versionWarning.understand')}
        </button>
      }
    >
      <div className="space-y-3">
        <p className="text-sm text-text-secondary">
          {t('versionWarning.message', {
            current,
            minimum,
          })}
        </p>
        <p className="text-xs text-text-muted">{t('versionWarning.suggestion')}</p>
      </div>
    </DialogFrame>
  );
}
