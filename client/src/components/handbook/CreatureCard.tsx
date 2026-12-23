import clsx from 'clsx';
import { useTranslation } from 'react-i18next';
import { handbookName } from '@/utils/handbook';
import type { Creature } from '@/utils/handbookCreatures';
import { creatureCardInfo, creatureRankTagClass, creatureThumbClass } from './creatureCardInfo';
import { HandbookItemIcon } from './HandbookItemIcon';
import { CollectIcon } from './CollectIcon';
import { BagCount, useBagEntry } from '../living/BagControls';

interface Props {
  item: Creature;
  checked: boolean;
  onOpen: (id: string) => void;
  onToggle: (id: string) => void;
  slot?: number;
  compact?: boolean;
}

/** Grid and game album share the same card. Only album slots carry a number and a missing marker. */
export function CreatureCard({ item, checked, onOpen, onToggle, slot, compact = false }: Props) {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? i18n.language;
  const name = handbookName(item.names, language);
  const inBag = useBagEntry(item.id);
  const label = (key: string) => t(`handbook.labels.${key}`, { defaultValue: key });
  const album = slot !== undefined;
  const markLabel = `${t('handbook.markOwned')} · ${name}`;
  const number = album && (
    <span className="absolute -top-2 left-2 rounded-xs border border-border bg-bg-elevated px-1.5 text-xs font-semibold tabular-nums text-text-secondary">
      {String(slot).padStart(2, '0')}
    </span>
  );
  const { rankText, locText, seasonPart, timePart, isSeasonRestricted, isTimeRestricted } =
    creatureCardInfo(item, language, t);

  return (
    <article
      data-creature-card={item.id}
      className={clsx(
        'relative @container min-w-0 rounded-panel border border-border bg-bg-elevated shadow-[var(--mp-card-shadow)] hover:border-border-strong transition-colors flex flex-col gap-3',
        album ? 'pt-4 pb-2.5 px-2.5 @[1400px]:px-3.5' : 'py-3.5 px-[clamp(14px,5cqi,18px)]',
      )}
    >
      {/* 图鉴里没收集的标「缺失」；收集状态看图标亮不亮，点图标切换 */}
      {album && !checked && (
        <span className="absolute -top-2 right-2 max-w-[calc(100cqi-38px)] truncate rounded-xs border border-border bg-bg-elevated px-1.5 text-caption font-semibold text-accent">
          {label('missing')}
        </span>
      )}
      {compact ? (
        <div className="flex flex-1 flex-col items-center gap-1">
          <CollectIcon checked={checked} label={markLabel} onToggle={() => onToggle(item.id)} className="inline-flex rounded-panel">
            <HandbookItemIcon name={item.names['zh-CN']} size={64} className="!bg-transparent" />
          </CollectIcon>
          <button type="button" onClick={() => onOpen(item.id)} className="flex flex-col items-center gap-1 text-sm font-semibold text-text-primary [overflow-wrap:anywhere] after:absolute after:inset-0 after:rounded-panel">
            {number}{name}
            <span className="text-xs font-normal text-text-secondary">{label(item.habitat)}</span>
          </button>
          <BagCount entry={inBag} />
        </div>
      ) : (
        <>
          <div className="flex flex-col items-center gap-1.5 min-w-0 @[145px]:flex-row @[145px]:items-start @[145px]:gap-2 @[190px]:gap-2.5 @[250px]:gap-[clamp(16px,5.5cqi,20px)]">
            <CollectIcon
              checked={checked}
              label={markLabel}
              onToggle={() => onToggle(item.id)}
              className={clsx(
                'w-[72px] h-[72px] rounded-panel p-1 border shrink-0 inline-flex items-center justify-center overflow-hidden',
                '@[145px]:@max-[190px]:size-[52px]',
                creatureThumbClass(item.rank),
              )}
            >
              <HandbookItemIcon name={item.names['zh-CN']} size={64} className="max-h-full max-w-full" />
            </CollectIcon>
            <div className="flex-1 min-w-0 max-w-full min-h-[72px] pt-[1px] flex flex-col gap-[5px] items-center @[145px]:items-start [overflow-wrap:anywhere]">
              <button
                type="button"
                onClick={() => onOpen(item.id)}
                className={clsx(
                  'text-heading font-bold leading-[22px] text-text-primary max-w-full @[145px]:text-left after:absolute after:inset-0 after:rounded-panel',
                  album ? '@[145px]:@max-[190px]:text-sm' : 'pr-3.5 truncate',
                )}
              >
                {number}{name}
              </button>
              <div className="flex flex-wrap justify-center @[145px]:justify-start gap-1">
                <span className={clsx('px-[5px] py-[1.5px] rounded-xs text-caption leading-[15px]', creatureRankTagClass(item.rank))}>
                  {rankText}
                </span>
                <span className="px-[5px] py-[1.5px] rounded-xs bg-bg-panel text-caption leading-[15px] font-medium text-text-secondary">
                  {label(item.kind)}
                </span>
                <BagCount entry={inBag} />
              </div>
              <span className="min-h-[18px] text-caption text-text-secondary text-center @[145px]:text-left">{locText}</span>
            </div>
          </div>
          <div className="mt-auto pt-[9px] border-t border-border/60 flex flex-wrap items-center justify-center @[145px]:justify-between gap-2 text-caption leading-4 text-text-muted tabular-nums [overflow-wrap:anywhere]">
            <span className="text-body font-semibold text-text-primary">
              {item.price !== null ? t('handbook.coinsAmount', { price: item.price }) : '—'}
            </span>
            <span className={clsx(
              'inline-flex items-center min-h-6 px-2 py-1 rounded-xs text-center',
              isSeasonRestricted || isTimeRestricted
                ? 'mp-chip-gold font-semibold'
                : 'bg-bg-panel text-text-secondary font-medium',
            )}>
              {seasonPart} · {timePart}
            </span>
          </div>
        </>
      )}
    </article>
  );
}
