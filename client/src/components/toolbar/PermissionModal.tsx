import { useTranslation } from 'react-i18next';
import { ShieldAlert, Loader2 } from 'lucide-react';
import { DialogFrame } from '@/components/ui/DialogFrame';

interface PermissionModalProps {
  isOpen: boolean;
  isRestarting: boolean;
  onCancel: () => void;
  onRestart: () => void;
}

export function PermissionModal({
  isOpen,
  isRestarting,
  onCancel,
  onRestart,
}: PermissionModalProps) {
  const { t } = useTranslation();

  return (
    <DialogFrame
      open={isOpen}
      onClose={onCancel}
      busy={isRestarting}
      width={440}
      closeLabel={t('common.close')}
      title={
        <span className="inline-flex items-center gap-2">
          <ShieldAlert className="w-4 h-4 text-warning shrink-0" />
          <span>{t('permission.title')}</span>
        </span>
      }
      footer={
        <>
          <button
            type="button"
            onClick={onCancel}
            disabled={isRestarting}
            className="mp-btn mp-btn-sm"
          >
            {t('common.cancel')}
          </button>
          <button
            type="button"
            onClick={onRestart}
            disabled={isRestarting}
            className="mp-btn mp-btn-sm mp-btn-primary"
          >
            {isRestarting ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>{t('permission.restarting')}</span>
              </>
            ) : (
              <>
                <ShieldAlert className="w-3.5 h-3.5" />
                <span>{t('permission.restart')}</span>
              </>
            )}
          </button>
        </>
      }
    >
      <p className="text-text-secondary text-sm leading-relaxed">{t('permission.message')}</p>
      <p className="text-text-muted text-xs mt-3">{t('permission.hint')}</p>
    </DialogFrame>
  );
}
