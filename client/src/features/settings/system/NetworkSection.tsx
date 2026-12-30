import { useSettingMatch } from '@/features/settings/settingFilter';
import { useTranslation } from 'react-i18next';
import { AggregatorSection } from '@/features/settings/basic/AggregatorSection';
import { UpdateSection } from '@/features/settings/UpdateSection';

export function NetworkSection() {
  const show = useSettingMatch();
  const { t } = useTranslation();
  return (
    <section id="section-network" className="space-y-4">
      <h2 className="text-base font-bold text-text-primary">{t('settings.nav.network')}</h2>
      {show('settings.aggregatorSource.title') && <AggregatorSection />}
      <UpdateSection mode="network" />
    </section>
  );
}
