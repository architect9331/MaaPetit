import { useTranslation } from 'react-i18next';
import { useAppStore } from '@/stores/appStore';
import { GAME_SERVERS, parseGameServer, SERVER_UTC_HOURS } from '@/catalog/gameClock';
import { sourceForServer } from '@/catalog/aggregatorSource';
import { HelpTip } from '@/components/ui/HelpTip';
import { SelectDropdown } from '@/components/ui/SelectDropdown';

export function AggregatorSection() {
  const { t } = useTranslation();
  const server = useAppStore(state => state.gameServer);
  const setServer = useAppStore(state => state.setGameServer);
  const title = t('settings.aggregatorSource.title');
  return (
    <div id="card-aggregator-source" className="mp-card flex flex-wrap items-center gap-4 p-4">
      <div className="min-w-0 flex flex-1 items-center gap-2">
        <h3 className="mp-card-title">{title}</h3>
        <HelpTip alwaysVisible content={t('settings.aggregatorSource.subtitle')} />
      </div>
      <SelectDropdown
        ariaLabel={title} value={server} className="w-52 max-w-full"
        options={GAME_SERVERS.map(value => {
          const hours = SERVER_UTC_HOURS[value];
          const name = t(`settings.aggregatorSource.short.${sourceForServer(value)}`);
          return { value, label: `${name} (UTC${hours > 0 ? '+' : ''}${hours})` };
        })}
        onChange={value => {
          const selected = parseGameServer(value);
          if (selected) setServer(selected);
        }}
      />
    </div>
  );
}
