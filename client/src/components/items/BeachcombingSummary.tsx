import { useAppStore } from '@/stores/appStore';
import { useState } from 'react';
import { Clock3, Shell } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useBeachcombingStats } from '@/hooks/useBeachcombingStats';
import { petitServerDayKey } from '@/stores/accountStateStore';
import { autoShoreSessions, beachSummary, liveSession } from '@/utils/beachcombingStats';
import { formatDuration } from '@/utils/fishingStats';
import { localizedCreatureName } from '@/catalog/handbookCreatures';
import { getHarvestSpeciesRarity, type HarvestSessionEntry } from '@/utils/harvestStats';

export function BeachcombingSummary({ sessions, now, day }: {
  sessions: HarvestSessionEntry[]; now: number; day: string;
}) {
  const { t, i18n } = useTranslation();
  const [wholeDay, setWholeDay] = useState(false);
  const rows = autoShoreSessions(sessions);
  if (!rows.length) return null;
  const running = liveSession(rows[0], now);
  const { count, seconds, items, latest, rate } = beachSummary(wholeDay ? rows : [rows[0]], now);
  const tr = (key: string) => t('stats.harvest.beach.' + key);
  const label = (name: string) => localizedCreatureName(name, i18n.language) || name;
  return (
    <section className="mp-card p-4 flex flex-col gap-3 min-w-0" aria-label={tr('title')}>
      <div className="flex items-center flex-wrap gap-2">
        <Shell className="size-4 text-accent shrink-0" />
        <h3 className="font-semibold text-sm text-text-primary">{tr('title')}</h3>
        <span className="text-xs text-text-muted tabular-nums">{day}</span>
        <div className="ml-auto flex rounded-lg bg-bg-secondary p-0.5 text-xs">
          {[false, true].map(all => (
            <button key={Number(all)} type="button" aria-pressed={all === wholeDay} onClick={() => setWholeDay(all)}
              className={all === wholeDay ? 'px-2.5 py-1 rounded-md bg-bg-elevated shadow-sm text-accent font-semibold' : 'px-2.5 py-1 text-text-secondary'}>
              {tr(all ? 'day' : running ? 'current' : 'last')}
            </button>
          ))}
        </div>
      </div>
      <div className="grid grid-cols-3 gap-2 tabular-nums">
        {[[tr('caught'), String(count)], [tr('rate'), rate === null ? '—' : rate.toFixed(1)],
          [tr('duration'), formatDuration(seconds)]].map(([title, value]) => (
          <div key={title} className="min-w-0">
            <div className="text-xs text-text-muted">{title}</div>
            <div className="mt-1 text-lg leading-6 font-semibold text-text-primary">{value}</div>
          </div>
        ))}
      </div>
      {latest?.name && <div className="flex items-center gap-2 text-xs text-text-secondary" aria-live="polite">
        <Clock3 className="size-3.5 shrink-0" />{tr('recent')}
        <strong className="text-text-primary">{label(latest.name)}</strong>
        <span className="tabular-nums text-text-muted">{latest.time.slice(11, 19) || latest.time}</span>
      </div>}
      <div className="border-t border-border pt-3 flex flex-wrap gap-1.5 text-xs">
        {items.map(([name, qty]) => {
          const rarity = getHarvestSpeciesRarity(name, 'shore');
          return (
            <span className="mp-pill mp-pill-neutral" key={name}>
              <span className={rarity === 'gold' ? 'mp-rarity-gold' : rarity === 'purple' ? 'mp-rarity-purple' : ''}>
                {label(name)}
              </span>
              <b className="tabular-nums">×{qty}</b>
            </span>
          );
        })}
        {!items.length && <span className="text-text-muted">{tr('waiting')}</span>}
      </div>
    </section>
  );
}

export function BeachcombingTaskSummary() {
  const snapshot = useBeachcombingStats(true);
  const { t } = useTranslation();
  const server = useAppStore(state => state.gameServer);
  if (!snapshot) return null;
  const day = petitServerDayKey(Date.now(), server);
  const sessions = snapshot.data?.stats?.kinds?.shore?.days?.[day]?.sessions ?? [];
  if (!autoShoreSessions(sessions).length) {
    return <div className="mp-card p-4 text-xs text-text-secondary">
      {t(snapshot.error ? 'stats.harvest.beach.unavailable' : 'stats.harvest.beach.empty')}
    </div>;
  }
  return <BeachcombingSummary day={day} sessions={sessions} now={snapshot.now} />;
}
