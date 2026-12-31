import { useTranslation } from 'react-i18next';
import { HotkeySection } from './HotkeySection';
import { TaskSettingsSection } from './TaskSettingsSection';

export function HotkeysPageSection() {
  const { t } = useTranslation();
  return (
    <section id="section-hotkeys" className="space-y-4">
      <h2 className="text-base font-bold text-text-primary">{t('settings.nav.hotkeys')}</h2>
      <HotkeySection embedded />
      <TaskSettingsSection
        sectionNames={['game_keys']}
        includeOption={(key) => key.startsWith('GameKey_')}
      />
    </section>
  );
}
