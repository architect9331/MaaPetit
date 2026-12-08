import { useTranslation } from 'react-i18next';
import { AlertTriangle } from 'lucide-react';
import { DialogFrame } from '@/components/ui/DialogFrame';
import type { PreflightIssue } from '@/utils/preflight';

export function PreflightDialog({
  issues,
  onCancel,
  onContinue,
}: {
  issues: PreflightIssue[];
  onCancel: () => void;
  onContinue: () => void;
}) {
  const { t } = useTranslation();

  return (
    <DialogFrame
      open
      onClose={onCancel}
      width={440}
      closeLabel={t('common.close')}
      title={
        <span className="inline-flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 text-warning shrink-0" />
          <span>{t('preflight.title')}</span>
        </span>
      }
      footer={
        <>
          <button type="button" onClick={onCancel} className="mp-btn mp-btn-sm">
            {t('preflight.fixFirst')}
          </button>
          <button type="button" onClick={onContinue} className="mp-btn mp-btn-sm mp-btn-primary">
            {t('preflight.continueRun')}
          </button>
        </>
      }
    >
      <ul className="space-y-3">
        {issues.map((issue) => (
          <li key={issue.id}>
            <p className="text-sm font-medium text-text-primary">{issue.title}</p>
            <p className="mt-0.5 text-xs leading-5 text-text-secondary">{issue.detail}</p>
            {issue.once && (
              <p className="mt-1 text-xs text-text-muted">{t('preflight.onceHint')}</p>
            )}
          </li>
        ))}
      </ul>
    </DialogFrame>
  );
}
