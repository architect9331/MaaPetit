import { useSettingMatch } from '@/components/settings/settingFilter';
import { useTranslation } from 'react-i18next';
import { isTauri } from '@/utils/paths';
import { WebServerSection } from '../WebServerSection';
import { AiAssistantSection } from '../AiAssistantSection';
import { BotControlCard } from './BotControlCard';
export function RemoteAccessSection() {
  const show = useSettingMatch();
  const { t } = useTranslation();
  return (
    <section className="space-y-4" id="section-remote">
      <h2 className="text-base font-bold text-text-primary">{t('settings.nav.remote')}</h2>
      {show('webserver.enabled', 'webserver.devices', 'webserver.allowLanAccess', 'webserver.port', 'webserver.address') && <WebServerSection compact />}
      {show('notification.botRemoteCardTitle', 'notification.botCommands', 'notification.botControl') && <BotControlCard />}
      {isTauri() && show('aiAssistantSection.title', 'aiAssistantSection.allowWrite') && <AiAssistantSection embedded />}
    </section>
  );
}
