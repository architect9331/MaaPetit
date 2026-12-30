import { useTranslation } from 'react-i18next';
import { ConfigTransfer } from './ConfigTransfer';

export function BackupSection() {
  const { t } = useTranslation();
  return (
    <section id="section-backup" className="space-y-4">
      <h2 className="text-base font-bold text-text-primary">{t('settings.nav.backup')}</h2>
      <ConfigTransfer />
    </section>
  );
}
