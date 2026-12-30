import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { compactSpecialties } from '@/catalog/isletTargets';
import { TierAmounts } from './IsletResources';
import { uiLanguage } from '@/i18n';
import { Check, ChevronRight, MapPin, X } from 'lucide-react';
import { IsletChestRow, type ChestMark } from './IsletChest';
import clsx from 'clsx';
import { handbookName, neighborText } from '@/catalog/gameNames';
import { getCompanions, neighborById } from '@/catalog/handbookNeighbors';
import { flowerTargets } from '@/catalog/handbookFlowers';
import { type FlowerFamilyId, type FlowerColorId } from '@/catalog/flowerHybrid';
import {
  galaxies,
  getIsletCreatureCount,
  getIsletCreatureGroups,
  getIsletCreatureIds,
  getIsletTiers,
  getSimilarIslets,
  isletsForCreature,
  starItems,
  type Islet,
} from '@/catalog/handbookStarsea';
import { HandbookSection, handbookControl } from '@/components/ui/HandbookUI';
import { HandbookLink } from '@/components/items/HandbookItem';
import { HandbookItemIcon } from '@/components/items/HandbookItemIcon';
import { caughtProgress, isMarked, type Marked } from '@/records/marks';
import { countText } from '@/utils/uiText';
import { galaxyInfo, starItemLabel } from '@/catalog/starseaLabels';

function caughtSuffix(ids: readonly string[], caught: Marked): string {
  const progress = caughtProgress(ids, caught);
  return progress.count > 0 ? ` (${countText(progress.caught)}/${progress.count})` : '';
}

export interface StarseaLinks {
  onJumpToCreature?: (id: string) => void;
  onJumpToFlower?: (family: FlowerFamilyId, color: FlowerColorId) => void;
  onJumpToNeighbor?: (id: string) => void;
}

type DetailProps = StarseaLinks & {
  islet: Islet;
  /** null 是不知道 */
  visited: boolean | null;
  compact?: boolean;
  hideHeader?: boolean;
  getRegion: (region: string) => string;
  onVisit: () => void;
  onHighlight: (id: string) => void;
  onSelect: (islet: Islet) => void;
  onCloseDrawer?: () => void;
  /** 生物图鉴里已收集的生物，岛上生物的图标按它亮或灰，不知道时都亮着 */
  caught: Marked;
  /** 这座岛的丰饶宝箱；没有宝箱的岛不传 */
  chest?: ChestMark;
};

type CompanionEntry = {
  neighbor: NonNullable<ReturnType<typeof neighborById.get>>;
  hobby: string;
  rank: number;
};

interface SharedDetailViewProps extends DetailProps {
  t: TFunction;
  locale: string;
  name: string;
  sectionId: string;
  creatureGroups: ReturnType<typeof getIsletCreatureGroups>;
  creatureCount: number;
  progressLabel: string;
  group: CompanionEntry[];
  label: (key: string) => string;
}

function CompactIsletDetails({
  islet,
  visited,
  hideHeader,
  getRegion,
  onVisit,
  onHighlight,
  onSelect,
  onCloseDrawer,
  onJumpToCreature,
  onJumpToFlower,
  onJumpToNeighbor,
  caught,
  chest,
  t,
  locale,
  name,
  sectionId,
  creatureGroups,
  creatureCount,
  progressLabel,
  group,
  label,
}: SharedDetailViewProps) {
  return (
    <div className="flex flex-col h-full min-h-0">
      {/* Sticky non-nested Drawer Header (omitted inside MobileSheet where Sheet header carries title/subtitle/action) */}
      {!hideHeader && (
        <header className="shrink-0 flex items-start justify-between gap-2 border-b border-border px-4 py-3.5">
          <div className="min-w-0 flex-1">
            <p className="text-xs font-semibold text-accent">
              {getRegion(islet.region ?? 'encounter')} · {label(islet.type)}
              {islet.plus ? t('handbook.plusSuffix') : ''}
            </p>
            <h3 className="mt-1 text-base font-bold text-text-primary leading-tight truncate">
              {name}
            </h3>
            {islet.unlockVisits != null && (
              <p className="mt-0.5 text-xs text-text-secondary">
                {t('handbook.unlockVisits', { count: islet.unlockVisits })}
              </p>
            )}
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              aria-pressed={visited ?? undefined}
              disabled={visited === null}
              onClick={onVisit}
              className={clsx(
                'mp-btn mp-btn-sm',
                visited &&
                  '!border-success/45 !bg-success/12 !text-success font-semibold',
              )}
            >
              {visited && <Check className="w-3.5 h-3.5 shrink-0" />}
              <span>{t(visited ? 'handbook.visited' : 'handbook.markVisited')}</span>
            </button>
            {onCloseDrawer && (
              <button
                type="button"
                onClick={onCloseDrawer}
                aria-label={t('common.close')}
                className="mp-icon-btn"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        </header>
      )}

      {/* Scrollable flat Drawer Body (zero nested boxes) */}
      <div className="flex-1 min-h-0 overflow-y-auto px-4 py-4 space-y-5">
        {hideHeader && islet.unlockVisits != null && (
          <p className="text-xs text-text-secondary">
            {t('handbook.unlockVisits', { count: islet.unlockVisits })}
          </p>
        )}
        {chest && <IsletChestRow {...chest} card={chest.card ?? undefined} />}
        <TierAmounts islet={islet} locale={locale} />
        {/* 能遇到的生物 */}
        <section id={sectionId + 'creatures'} className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-xs font-semibold text-text-secondary">
              {t('handbook.isletCreatures')}
            </h4>
            <span className="text-xs text-text-muted tabular-nums" data-islet-progress>
              {progressLabel}
            </span>
          </div>
          {creatureGroups.map(
            ({ kind, entries }) =>
              entries.length > 0 && (
                <div key={kind} className="space-y-1.5">
                  {creatureGroups.filter((g) => g.entries.length > 0).length > 1 && (
                    <div className="text-xs font-medium text-text-muted">
                      {label(kind)}
                    </div>
                  )}
                  <div className="flex flex-col gap-1.5">
                    {entries.map(({ id, creature, names }, index) => (
                      <div
                        key={`${id}-${index}`}
                        data-creature-id={id}
                        data-creature-caught={caught ? (caught.has(id) ? 'yes' : 'no') : 'unknown'}
                        className="mp-dex-link-row"
                      >
                        {creature ? (
                          <>
                            <button
                              type="button"
                              onClick={onJumpToCreature ? () => onJumpToCreature(id) : undefined}
                              className="flex items-center gap-2 min-w-0 flex-1 text-left"
                            >
                              <HandbookItemIcon
                                name={creature.names['zh-CN']}
                                size={22}
                                className={clsx(isMarked(caught, id) === false && 'grayscale opacity-40')}
                              />
                              <span className="font-medium text-text-primary truncate">
                                {handbookName(creature.names, locale)}
                              </span>
                              {creature.rank === 3 && (
                                <span className="mp-pill gold shrink-0">{label('gold')}</span>
                              )}
                              {creature.rank === 2 && (
                                <span className="mp-pill purple shrink-0">{label('purple')}</span>
                              )}
                            </button>
                            <div className="flex items-center gap-1 shrink-0">
                              <button
                                type="button"
                                onClick={() => onHighlight(id)}
                                data-mp-tooltip={`${t('handbook.highlightMap')} · ${t('handbook.otherIslets', {
                                  count: Math.max(0, isletsForCreature(id).length - 1),
                                })}`}
                                className="inline-flex items-center gap-1 rounded-sm px-1.5 py-0.5 text-xs text-text-secondary hover:bg-bg-panel hover:text-accent transition-colors"
                              >
                                <MapPin className="w-3 h-3 shrink-0" />
                                <span>{t('handbook.locateOnIslet')}</span>
                              </button>
                              {onJumpToCreature && (
                                <button
                                  type="button"
                                  onClick={() => onJumpToCreature(id)}
                                  aria-label={handbookName(creature.names, locale)}
                                  className="p-0.5 text-text-muted hover:text-text-primary"
                                >
                                  <ChevronRight className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          </>
                        ) : (
                          <div className="flex items-center gap-2 min-w-0 flex-1">
                            {names && <HandbookItemIcon name={names['zh-CN']} size={22} />}
                            <span className="font-medium text-text-primary truncate">
                              {names ? handbookName(names, locale) : `#${id}`}
                            </span>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              ),
          )}
          {creatureCount === 0 && (
            <p className="text-xs text-text-muted">{t('handbook.noResults')}</p>
          )}
        </section>

        {/* 岛屿特产与花卉 */}
        {islet.specialties.length > 0 && (
          <section id={sectionId + 'specialties'} className="space-y-2 pt-3 border-t border-border">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-xs font-semibold text-text-secondary">
                {t('handbook.specialties')}
              </h4>
              <span className="text-xs text-text-muted tabular-nums">
                {t('handbook.specialtyCount', { count: islet.specialties.length })}
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {islet.specialties.map(({ itemId, kind, link }) => {
                const item = starItems[itemId];
                const target = link?.kind === 'flower' ? flowerTargets.get(link.id) : undefined;
                if (!item) return null;
                const interactive = Boolean(target && onJumpToFlower);
                return (
                  <button
                    key={itemId}
                    type="button"
                    disabled={!interactive}
                    onClick={
                      target && onJumpToFlower
                        ? () => onJumpToFlower(target.family, target.color)
                        : undefined
                    }
                    className={clsx(
                      'mp-dex-chip',
                      interactive && 'cursor-pointer hover:border-accent/45',
                      !interactive && 'cursor-default',
                    )}
                  >
                    <HandbookItemIcon name={item['zh-CN']} size={16} />
                    <span>{starItemLabel(item, locale)}</span>
                    {!target && (
                      <span className="text-text-muted">
                        {label(kind === 'ore' ? 'mineral' : kind)}
                      </span>
                    )}
                    {interactive && <ChevronRight className="w-3.5 h-3.5 text-text-muted" />}
                  </button>
                );
              })}
            </div>
          </section>
        )}

        {/* 推荐同行友邻 */}
        {group.length > 0 && (
          <section id={sectionId + 'companions'} className="space-y-2 pt-3 border-t border-border">
            <h4 className="text-xs font-semibold text-text-secondary">
              {t('handbook.companions')}
            </h4>
            <div className="flex flex-wrap gap-1.5">
              {group.map(({ neighbor, hobby, rank }) => (
                <button
                  key={neighbor.id}
                  type="button"
                  onClick={onJumpToNeighbor ? () => onJumpToNeighbor(neighbor.id) : undefined}
                  className={clsx('mp-dex-chip', rank === 2 && 'active')}
                >
                  <HandbookItemIcon name={neighbor.names['zh-CN']} size={16} rounded />
                  <span>
                    {handbookName(neighbor.names, locale)}
                    {hobby ? ` · ${neighborText(hobby, locale)}` : ''}
                  </span>
                  {onJumpToNeighbor && <ChevronRight className="w-3.5 h-3.5 text-text-muted" />}
                </button>
              ))}
            </div>
          </section>
        )}

        {/* 相似星屿 */}
        {getSimilarIslets(islet).length > 0 && (
          <section className="space-y-2 pt-3 border-t border-border">
            <h4 className="text-xs font-semibold text-text-secondary">
              {t('handbook.similarIslets')}
            </h4>
            <div className="flex flex-wrap gap-1.5">
              {getSimilarIslets(islet).map(({ islet: candidate, common }) => (
                <button
                  key={candidate.id}
                  type="button"
                  onClick={() => onSelect(candidate)}
                  className="mp-dex-chip"
                >
                  <span>{handbookName(candidate.names, locale)}</span>
                  <span className="text-text-muted">· {common}</span>
                </button>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}

function ExpandedIsletDetails({
  islet,
  visited,
  getRegion,
  onVisit,
  onHighlight,
  onSelect,
  onCloseDrawer,
  onJumpToCreature,
  onJumpToFlower,
  onJumpToNeighbor,
  caught,
  chest,
  t,
  locale,
  name,
  sectionId,
  creatureGroups,
  creatureCount,
  progressLabel,
  group,
  label,
}: SharedDetailViewProps) {
  const levels = getIsletTiers(islet);
  const galaxy = galaxies.find((entry) => entry.id === islet.galaxy);
  const goTo = (section: string) =>
    document.getElementById(sectionId + section)?.scrollIntoView({ block: 'nearest' });
  const summaries = [
    { id: 'creatures', label: progressLabel },
    { id: 'specialties', label: t('handbook.specialtyCount', { count: islet.specialties.length }) },
    {
      id: 'companions',
      label: group[0]
        ? handbookName(group[0].neighbor.names, locale) + (group[0].hobby ? ' · ' + neighborText(group[0].hobby, locale) : '')
        : t('handbook.companions'),
    },
  ];

  return (
    <div className="space-y-4">
      <section className="space-y-3 mp-surface p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <p className="text-xs font-semibold text-accent">
              {getRegion(islet.region ?? 'encounter')} · {label(islet.type)}
              {islet.plus ? ' +' : ''}
            </p>
            <h3 className="text-xl font-bold">{name}</h3>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              className={handbookControl}
              aria-pressed={visited ?? undefined}
              disabled={visited === null}
              onClick={onVisit}
            >
              {t(visited ? 'handbook.visited' : 'handbook.markVisited')}
            </button>
            {onCloseDrawer && (
              <button
                type="button"
                onClick={onCloseDrawer}
                aria-label={t('common.close')}
                className="mp-icon-btn"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>
        {islet.unlockVisits != null && (
          <p className="text-xs text-text-secondary">
            {t('handbook.unlockVisits', { count: islet.unlockVisits })}
          </p>
        )}
        {chest && <IsletChestRow {...chest} card={chest.card ?? undefined} />}
        <TierAmounts islet={islet} locale={locale} />
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          {summaries.map((entry) => (
            <button
              key={entry.id}
              type="button"
              className={handbookControl}
              onClick={() => goTo(entry.id)}
            >
              {entry.label} ↓
            </button>
          ))}
        </div>
      </section>

      <HandbookSection id={sectionId + 'creatures'} title={t('handbook.isletCreatures')}>
        {creatureGroups.map(
          ({ kind, entries }) =>
            entries.length > 0 && (
              <div key={kind} className="space-y-2">
                <h4 className="text-xs font-semibold text-text-secondary">
                  {label(kind)}{caughtSuffix(entries.map(({ id }) => id), caught)}
                </h4>
                <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {entries.map(({ id, creature, names }, index) => (
                    <article
                      key={`${id}-${index}`}
                      data-creature-id={id}
                      data-creature-caught={caught ? (caught.has(id) ? 'yes' : 'no') : 'unknown'}
                      className={clsx(
                        'min-w-0 space-y-1.5 rounded-md border border-border bg-bg-canvas p-2.5',
                        // 只有生物图鉴能登记的才分收没收集；登记不了的（如贝壳 42015、42016）照常显示
                        creature && isMarked(caught, id) === false && '[&_img]:grayscale [&_img]:opacity-40',
                      )}
                    >
                      {creature ? (
                        <>
                          <HandbookLink
                            icon={creature.names['zh-CN']}
                            onClick={onJumpToCreature && (() => onJumpToCreature(id))}
                          >
                            {handbookName(creature.names, locale)} ›
                          </HandbookLink>
                          <button
                            type="button"
                            className="block text-xs font-medium text-text-secondary hover:text-accent hover:underline"
                            onClick={() => onHighlight(id)}
                          >
                            {t('handbook.highlightMap')} ·{' '}
                            {t('handbook.otherIslets', {
                              count: Math.max(0, isletsForCreature(id).length - 1),
                            })}
                          </button>
                        </>
                      ) : (
                        <>
                          <div className="flex items-center gap-2 text-sm font-semibold text-text-primary">
                            {names && <HandbookItemIcon name={names['zh-CN']} size={28} />}
                            <span className="min-w-0 [overflow-wrap:anywhere]">
                              {names ? handbookName(names, locale) : `#${id}`}
                            </span>
                          </div>
                          <p className="text-xs text-text-secondary">
                            {t('handbook.unlistedCreature', { id })}
                          </p>
                        </>
                      )}
                    </article>
                  ))}
                </div>
              </div>
            ),
        )}
        {creatureCount === 0 && (
          <p className="text-sm text-text-secondary">{t('handbook.noResults')}</p>
        )}
      </HandbookSection>

      <HandbookSection id={sectionId + 'specialties'} title={t('handbook.specialties')}>
        <div className="flex flex-wrap gap-2">
          {islet.specialties.map(({ itemId, kind, link }) => {
            const item = starItems[itemId];
            const target = link?.kind === 'flower' ? flowerTargets.get(link.id) : undefined;
            return (
              item && (
                <HandbookLink
                  key={itemId}
                  icon={item['zh-CN']}
                  onClick={
                    target && onJumpToFlower
                      ? () => onJumpToFlower(target.family, target.color)
                      : undefined
                  }
                >
                  {starItemLabel(item, locale)} · {label(kind === 'ore' ? 'mineral' : kind)}{' '}
                  {target && ' ›'}
                </HandbookLink>
              )
            );
          })}
        </div>
        {!islet.specialties.length && (
          <p className="text-sm text-text-secondary">{t('handbook.noResults')}</p>
        )}
      </HandbookSection>

      <HandbookSection id={sectionId + 'companions'} title={t('handbook.companions')}>
        <div className="flex flex-wrap gap-2">
          {group.map(({ neighbor, hobby, rank }) => (
            <HandbookLink
              key={neighbor.id}
              icon={neighbor.names['zh-CN']}
              active={rank === 2}
              onClick={onJumpToNeighbor && (() => onJumpToNeighbor(neighbor.id))}
            >
              {handbookName(neighbor.names, locale)} {rank === 2 && '☆'} {hobby && `· ${neighborText(hobby, locale)}`}
            </HandbookLink>
          ))}
        </div>
        {!group.length && <p className="text-sm text-text-secondary">{t('handbook.noResults')}</p>}
      </HandbookSection>

      {levels.length > 0 && (
        <HandbookSection title={t('handbook.isletTiers')}>
          <div className="flex h-2 overflow-hidden rounded-full bg-bg-tertiary" aria-hidden="true">
            {levels.map((pct, index) => (
              <div
                key={index}
                style={{ width: `${pct}%` }}
                className={['bg-accent', 'bg-success', 'bg-warning', 'bg-text-secondary'][index]}
              />
            ))}
          </div>
          <p className="text-xs text-text-secondary">
            {levels.map((pct, index) => t('handbook.isletTier', { tier: index + 1, pct })).join(' · ')}
          </p>
          {islet.levels !== levels && (
            <p className="text-xs text-text-secondary">{t('handbook.isletTierEstimate')}</p>
          )}
        </HandbookSection>
      )}

      <HandbookSection title={t('handbook.similarIslets')}>
        <div className="flex flex-wrap gap-2">
          {getSimilarIslets(islet).map(({ islet: candidate, common }) => (
            <HandbookLink key={candidate.id} onClick={() => onSelect(candidate)}>
              {handbookName(candidate.names, locale)} ·{' '}
              {t('handbook.sharedCreatures', { count: common })}
            </HandbookLink>
          ))}
        </div>
      </HandbookSection>

      {galaxy && (() => {
        const locGalaxy = galaxyInfo(galaxy.id, locale);
        return (
          <HandbookSection title={handbookName(galaxy.names, locale)}>
            <p className="text-sm font-semibold">
              {locGalaxy ? `${locGalaxy.landform} · ${locGalaxy.tree}` : `${galaxy.landform} · ${galaxy.tree}`}
            </p>
            <p className="whitespace-pre-line text-xs text-text-secondary">
              {locGalaxy ? locGalaxy.desc : galaxy.desc}
            </p>
          </HandbookSection>
        );
      })()}
    </div>
  );
}

export function IsletDetails(props: DetailProps) {
  const { islet, compact = false, caught } = props;
  const { t, i18n } = useTranslation();
  const locale = uiLanguage(i18n.resolvedLanguage ?? i18n.language);
  const name = handbookName(islet.names, locale);
  const sectionId = useId();
  const creatureGroups = getIsletCreatureGroups(islet);
  const creatureCount = getIsletCreatureCount(islet);
  // 岛上生物的收集进度（按生物图鉴的记录），没有图鉴能登记的生物时说明一句
  const progress = caughtProgress(getIsletCreatureIds(islet), caught);
  const progressLabel = compact && progress.count > 0 && progress.caught !== null
    ? t('handbook.plan.missingShort', { count: progress.count - progress.caught })
    : progress.count > 0 ? t('handbook.isletCaught', { ...progress, caught: countText(progress.caught) }) : t('handbook.isletCaughtNone');
  const companion = getCompanions(islet.type);
  const encounters = islet.neighbors.flatMap((id) => {
    const neighbor = neighborById.get(id);
    return neighbor ? [{ neighbor, hobby: '', rank: 0 }] : [];
  });
  const group = companion.length ? companion : encounters;
  const label = (key: string) => t(`handbook.labels.${key}`, { defaultValue: key });

  const shared: SharedDetailViewProps = {
    ...props,
    islet: { ...islet, specialties: compactSpecialties(islet) },
    t,
    locale,
    name,
    sectionId,
    creatureGroups,
    creatureCount,
    progressLabel,
    group,
    label,
  };

  return compact ? <CompactIsletDetails {...shared} /> : <ExpandedIsletDetails {...shared} />;
}
