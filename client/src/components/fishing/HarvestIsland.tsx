import { Bug, ChevronDown, Lock, Shell, Unlock } from 'lucide-react';
import type { PointerEventHandler, RefObject } from 'react';
import { uiLanguage } from '@/i18n';
import { localizedCreatureName } from '@/utils/handbookCreatures';
import { useTranslation } from 'react-i18next';
import type { HarvestActivity, IslandScene } from '@/utils/harvestIsland';
import { NumberRoller } from './NumberRoller';

export function HarvestIcon({ scene, className }: { scene: IslandScene; className: string }) {
  const Icon = scene === 'shore' ? Shell : Bug;
  return <Icon className={className} />;
}

interface Props {
  activity: HarvestActivity;
  headerRef: RefObject<HTMLDivElement | null>;
  onPointerDown: PointerEventHandler<HTMLDivElement>;
  expanded: boolean;
  light: boolean;
  locked: boolean;
  onToggleLock: () => void;
}

export function HarvestIsland({ activity, headerRef, onPointerDown, expanded, light, locked, onToggleLock }: Props) {
  const { t, i18n } = useTranslation();
  const displayName = (name: string) => localizedCreatureName(name.trim(), uiLanguage(i18n.language)) || '—';
  const { scene } = activity;
  const accent = scene === 'shore'
    ? (light ? 'text-sky-700' : 'text-sky-300')
    : (light ? 'text-emerald-700' : 'text-emerald-300');
  const surface = light ? 'bg-slate-900/5' : 'bg-white/10';
  const metrics = activity.caught ? [
    [t('harvestIsland.session'), activity.catches, accent],
    [t('harvestIsland.species'), activity.species, ''],
    [t('stats.harvest.rarity.purple'), activity.purple, light ? 'text-purple-700' : 'text-purple-300'],
    [t('stats.harvest.rarity.gold'), activity.gold, light ? 'text-amber-800' : 'text-amber-300'],
    [t('stats.harvest.rarity.radiant'), activity.radiant, light ? 'text-pink-700' : 'text-pink-300'],
  ] as const : [];

  return (
    <>
      <div data-island-header ref={headerRef} onPointerDown={onPointerDown}
        className="cursor-grab space-y-2 px-4 py-3 active:cursor-grabbing">
        <div className="flex items-center gap-2 text-xs">
          <span className={`flex shrink-0 items-center gap-1.5 font-bold ${accent}`}>
            <HarvestIcon scene={scene} className="size-4" />
            {t(`stats.harvest.kinds.${scene}.shortLabel`)}
          </span>
          <span className="min-w-0 flex-1 truncate font-semibold" aria-live="polite">
            {activity.caught ? displayName(activity.name) : t('harvestIsland.attempt')}
          </span>
          {activity.caught && activity.hourly != null && (
            <span className={`rounded-full px-2 py-1 text-xs tabular-nums ${surface}`}>
              {activity.hourly.toFixed(1)} {t('stats.harvest.beach.perHour')}
            </span>
          )}
          {activity.caught && activity.hourly === undefined && <span className={`rounded-full px-2 py-1 text-xs ${surface}`}>
            {t('stats.harvest.common.newCount', { n: activity.discoveries })}
          </span>}
          <button type="button" data-no-drag="true" onClick={onToggleLock}
            aria-label={t(locked ? 'fishingIsland.lockTitleIslandOn' : 'fishingIsland.lockTitleIslandOff')}
            className="grid size-6 place-items-center rounded-lg hover:bg-slate-400/20">
            {locked ? <Lock className="size-3.5" /> : <Unlock className="size-3.5" />}
          </button>
          <ChevronDown className={`size-4 transition-transform motion-reduce:transition-none ${expanded ? 'rotate-180' : ''}`} />
        </div>
        {activity.caught && <div className="grid grid-cols-5 gap-1">
          {metrics.map(([label, value, color]) => (
            <div className="min-w-0 text-center" key={label}>
              <NumberRoller value={String(value)} className={`text-xl font-bold ${color}`} />
              <div className="truncate text-xs opacity-80">{label}</div>
            </div>
          ))}
        </div>}
      </div>
      {expanded && <div className={`space-y-2 px-5 py-3 text-xs ${surface}`}>
        {activity.caught && activity.top.length ? activity.top.map(([name, count], index) => (
          <div key={`${index}:${name}`} className="flex items-center gap-3">
            <span className="w-36 truncate">{displayName(name)}</span>
            <div className={`h-1.5 flex-1 overflow-hidden rounded-full ${surface}`}>
              <div className={`h-full rounded-full bg-current ${accent}`}
                style={{ width: `${100 * count / Math.max(1, activity.catches)}%` }} />
            </div>
            <strong className="w-10 text-right tabular-nums">{count}</strong>
          </div>
        )) : t(`stats.harvest.kinds.${scene}.emptyHint`)}
      </div>}
    </>
  );
}
