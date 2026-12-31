import { useTranslation } from 'react-i18next';
import { TaskSettingsSection } from './TaskSettingsSection';

export function TaskRuntimeSection() {
  const { t } = useTranslation();
  return (
    <section id="section-task-runtime" className="space-y-4">
      <h2 className="text-base font-bold text-text-primary">{t('settings.nav.taskRuntime')}</h2>
      <TaskSettingsSection sectionNames={['task_behavior']} />
      <TaskSettingsSection
        sectionNames={['game_keys']}
        includeOption={(key) => !key.startsWith('GameKey_')}
        titleOverride={t('settings.nav.taskRuntime')}
      />
      <TaskSettingsSection sectionNames={['pickup_assist', 'rhythm_assist']} />
    </section>
  );
}
