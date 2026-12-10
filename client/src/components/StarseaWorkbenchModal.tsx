import { useEffect, useId, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import { useHandbookProgress } from '@/hooks/useHandbookProgress';
import { handbookName } from '@/utils/handbook';
import { creatureById } from '@/utils/handbookCreatures';
import { getCompanions, neighborById } from '@/utils/handbookNeighbors';
import { flowerTargets } from '@/utils/handbookFlowers';
import type { FlowerFamilyId, FlowerColorId } from '@/utils/flowerHybrid';
import {
  filterIslets,
  galaxies,
  getIsletCreatureCount,
  getIsletCreatureGroups,
  getIsletTiers,
  getSimilarIslets,
  isletById,
  isletsForCreature,
  regions,
  starItems,
  starMaps,
  type Islet,
} from '@/utils/handbookStarsea';
import { DialogFrame } from './ui/DialogFrame';
import {
  HandbookCard,
  HandbookChoice,
  HandbookLink,
  HandbookModal,
  HandbookSearch,
  HandbookSection,
  handbookControl,
  handbookGrid,
} from './handbook/HandbookUI';
import { HandbookItemIcon } from './handbook/HandbookItemIcon';
import { StarseaMap } from './handbook/StarseaMap';

const IDS = new Set(isletById.keys());
type StarView = 'map' | 'grid' | 'list';

interface Props {
  open: boolean;
  onClose: () => void;
  variant?: 'modal' | 'page';
  backBanner?: ReactNode;
  initialIsletId?: string | null;
  initialHighlightCreatureId?: string | null;
  onJumpToCreature?: (id: string) => void;
  onJumpToFlower?: (family: FlowerFamilyId, color: FlowerColorId) => void;
  onJumpToNeighbor?: (id: string) => void;
}

type DetailProps = Pick<Props, 'onJumpToCreature' | 'onJumpToFlower' | 'onJumpToNeighbor'> & {
  islet: Islet;
  visited: boolean;
  compact?: boolean;
  getRegion: (region: string) => string;
  onVisit: () => void;
  onHighlight: (id: string) => void;
  onSelect: (islet: Islet) => void;
  onCloseDrawer?: () => void;
};

function IsletDetails({
  islet,
  visited,
  compact = false,
  getRegion,
  onVisit,
  onHighlight,
  onSelect,
  onCloseDrawer,
  onJumpToCreature,
  onJumpToFlower,
  onJumpToNeighbor,
}: DetailProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language;
  const name = handbookName(islet.names, locale);
  const sectionId = useId();
  const creatureGroups = getIsletCreatureGroups(islet);
  const creatureCount = getIsletCreatureCount(islet);
  const levels = getIsletTiers(islet);
  const companion = getCompanions(islet.type);
  const encounters = islet.neighbors.flatMap((id) => {
    const neighbor = neighborById.get(id);
    return neighbor ? [{ neighbor, hobby: '', rank: 0 }] : [];
  });
  const group = companion.length ? companion : encounters;
  const galaxy = galaxies.find((entry) => entry.id === islet.galaxy);
  const label = (key: string) => t(`handbook.labels.${key}`, { defaultValue: key });
  const goTo = (section: string) =>
    document.getElementById(sectionId + section)?.scrollIntoView({ block: 'nearest' });
  const summaries = [
    { id: 'creatures', label: t('handbook.creatureCount', { count: creatureCount }) },
    { id: 'specialties', label: t('handbook.specialtyCount', { count: islet.specialties.length }) },
    {
      id: 'companions',
      label: group[0]
        ? handbookName(group[0].neighbor.names, locale) + (group[0].hobby ? ' · ' + group[0].hobby : '')
        : t('handbook.companions'),
    },
  ];

  return (
    <div className="space-y-4">
      <section className="space-y-3 rounded-[8px] border border-border bg-bg-elevated p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <p className="text-xs font-semibold text-accent">
              {getRegion(islet.region ?? 'encounter')} · {label(islet.type)}
              {islet.plus ? ' +' : ''}
            </p>
            <h3 className={compact ? 'text-lg font-bold' : 'text-xl font-bold'}>{name}</h3>
            <p className="text-xs text-text-secondary">
              {islet.names.en} · {islet.names['zh-TW']}
            </p>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              className={handbookControl}
              aria-pressed={visited}
              onClick={onVisit}
            >
              {t(visited ? 'handbook.visited' : 'handbook.markVisited')}
            </button>
            {onCloseDrawer && (
              <button
                type="button"
                onClick={onCloseDrawer}
                aria-label={t('common.close')}
                className="mp-icon-btn !w-8 !h-8"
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
        <div className={compact ? 'flex flex-wrap gap-1.5' : 'grid grid-cols-1 gap-2 sm:grid-cols-3'}>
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
                  {label(kind)} ({entries.length})
                </h4>
                <div className={compact ? 'grid grid-cols-1 gap-2' : 'grid gap-2 sm:grid-cols-2 lg:grid-cols-3'}>
                  {entries.map(({ id, creature, names }, index) => (
                    <article
                      key={`${id}-${index}`}
                      data-creature-id={id}
                      className="min-w-0 space-y-1.5 rounded-[8px] border border-border bg-bg-canvas p-2.5"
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
                  {handbookName(item, locale)} · {label(kind === 'ore' ? 'mineral' : kind)}{' '}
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
              {handbookName(neighbor.names, locale)} {rank === 2 && '☆'} {hobby && `· ${hobby}`}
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

      {galaxy && (
        <HandbookSection title={handbookName(galaxy.names, locale)}>
          <p className="text-sm font-semibold">
            {galaxy.landform} · {galaxy.tree}
          </p>
          <p className="whitespace-pre-line text-xs text-text-secondary">{galaxy.desc}</p>
        </HandbookSection>
      )}
    </div>
  );
}

export function StarseaWorkbenchModal({
  open,
  onClose,
  variant = 'modal',
  backBanner,
  initialIsletId,
  initialHighlightCreatureId,
  ...links
}: Props) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language;
  const isPage = variant === 'page';
  const initial = initialIsletId ? isletById.get(initialIsletId) : undefined;
  const [selected, setSelected] = useState<string | null>(initial?.id ?? null);
  const [highlight, setHighlight] = useState(initialHighlightCreatureId ?? null);
  const [region, setRegion] = useState(initial ? initial.region ?? 'encounter' : regions[0].id);
  const [view, setView] = useState<StarView>(
    isPage
      ? initial && !initial.region
        ? 'grid'
        : 'map'
      : initial && !initialHighlightCreatureId
        ? 'grid'
        : 'map',
  );
  const [query, setQuery] = useState('');
  const detailSectionId = useId();
  const { owned, saveFailed, toggle } = useHandbookProgress('maapetit-starsea-visited-v1', IDS, open);

  // Sync second/subsequent deep-link targets when Starsea workbench is already mounted
  useEffect(() => {
    if (!open) return;
    if (initialIsletId) {
      const target = isletById.get(initialIsletId);
      if (target) {
        setRegion(target.region ?? 'encounter');
        setSelected(target.id);
        setView(
          isPage
            ? target.region
              ? 'map'
              : 'grid'
            : !initialHighlightCreatureId
              ? 'grid'
              : 'map',
        );
      }
    }
    if (initialHighlightCreatureId !== undefined) {
      setHighlight(initialHighlightCreatureId ?? null);
      if (initialHighlightCreatureId) setView('map');
    }
  }, [open, isPage, initialIsletId, initialHighlightCreatureId]);

  // Escape closes non-blocking right drawer in page mode
  useEffect(() => {
    if (!open || !isPage || !selected) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSelected(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, isPage, selected]);

  const map = starMaps[region];
  const effectiveView = !map && view === 'map' ? 'grid' : view;
  const visible = filterIslets(region, query);
  const islet = selected ? isletById.get(selected) : undefined;
  const fullRegion = filterIslets(region, '');
  const highlightCreature = highlight ? creatureById.get(highlight) : undefined;
  const highlighted = new Set(
    highlightCreature ? isletsForCreature(highlightCreature.id).map((item) => item.id) : [],
  );
  const detailMode = !isPage && Boolean(islet && effectiveView !== 'map');

  const getRegion = (id: string) => {
    const definition = regions.find((entry) => entry.id === id);
    return definition ? handbookName(definition.names, locale) : t('handbook.encounters');
  };
  const changeRegion = (id: string) => {
    setRegion(id);
    setSelected(null);
    setQuery('');
  };
  const selectIslet = (item: Islet) => {
    setRegion(item.region ?? 'encounter');
    setSelected(item.id);
    setQuery('');
    if (!isPage) {
      requestAnimationFrame(() =>
        document.getElementById(detailSectionId)?.scrollIntoView({ block: 'start' }),
      );
    }
  };
  const showHighlight = (id: string) => {
    setHighlight(id);
    setView('map');
    if (!map) {
      const next = isletsForCreature(id).find((entry) => entry.region);
      if (next) selectIslet(next);
    }
  };

  if (isPage) {
    return (
      <HandbookModal
        open={open}
        onClose={onClose}
        variant="page"
        backBanner={backBanner}
        noBodyPadding
        title={t('handbook.starsea')}
        saveFailed={saveFailed}
        headerExtra={
          <HandbookChoice
            value={effectiveView}
            label={t('handbook.layout')}
            onChange={(next) => {
              setView(next);
              setSelected(null);
            }}
            options={(map ? (['map', 'grid', 'list'] as const) : (['grid', 'list'] as const)).map(
              (id) => ({ id, label: t(`handbook.${id}`) }),
            )}
          />
        }
      >
        <div className="flex-1 min-h-0 flex overflow-hidden">
          {/* Left Stage: Region selector + Search + Option B Map (or Grid/List for encounters) */}
          <div className="flex-1 min-w-0 flex flex-col overflow-y-auto px-6 py-4 gap-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
              <HandbookChoice
                value={region}
                onChange={changeRegion}
                label={t('handbook.labels.area')}
                options={[...regions.map((entry) => entry.id), 'encounter'].map((id) => ({
                  id,
                  label: `${getRegion(id)} (${filterIslets(id, '').length})`,
                }))}
              />
              <div className="flex items-center gap-2.5 flex-1 min-w-[200px] max-w-[360px] justify-end">
                <HandbookSearch
                  value={query}
                  onChange={(value) => {
                    setQuery(value);
                    setSelected(null);
                  }}
                />
                <span className="text-xs text-text-muted tabular-nums whitespace-nowrap">
                  {t('handbook.visitedCount', {
                    count: fullRegion.filter((item) => owned.has(item.id)).length,
                    total: fullRegion.length,
                  })}
                </span>
              </div>
            </div>

            {highlightCreature && (
              <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-accent/35 bg-[var(--mp-accent-soft)] px-3 py-2 text-xs">
                <span>
                  {t('handbook.highlighting', {
                    name: handbookName(highlightCreature.names, locale),
                    count: highlighted.size,
                  })}
                </span>
                <button
                  type="button"
                  className={handbookControl}
                  onClick={() => setHighlight(null)}
                >
                  {t('handbook.clear')}
                </button>
              </div>
            )}

            {map && effectiveView === 'map' ? (
              <StarseaMap
                map={map}
                regionId={region}
                name={getRegion(region)}
                stationLabel={t('handbook.station')}
                islets={visible}
                selected={selected}
                visited={owned}
                highlighted={highlighted}
                getName={(item) => handbookName(item.names, locale)}
                getRegion={getRegion}
                onSelect={(id) => setSelected((prev) => (prev === id ? null : id))}
                onGate={changeRegion}
              />
            ) : visible.length ? (
              <div className={effectiveView === 'grid' ? handbookGrid : 'space-y-2'}>
                {visible.map((item) => (
                  <HandbookCard
                    key={item.id}
                    name={handbookName(item.names, locale)}
                    icon={starItems[item.specialties[0]?.itemId]?.['zh-CN'] ?? item.names['zh-CN']}
                    layout={effectiveView === 'list' ? 'list' : 'grid'}
                    badge={
                      highlighted.has(item.id)
                        ? t('handbook.highlightMap')
                        : t(`handbook.labels.${item.type}`, { defaultValue: item.type })
                    }
                    subtitle={t('handbook.creatureCount', { count: getIsletCreatureCount(item) })}
                    onOpen={() => setSelected(item.id)}
                    mark={{
                      checked: owned.has(item.id),
                      label: `${t('handbook.markVisited')} · ${handbookName(item.names, locale)}`,
                      onToggle: () => toggle(item.id),
                    }}
                  />
                ))}
              </div>
            ) : (
              <div className="flex-1 min-h-[200px] flex items-center justify-center rounded-[8px] border border-dashed border-border bg-bg-elevated text-sm text-text-secondary">
                {t('handbook.noResults')}
              </div>
            )}
          </div>

          {/* Non-blocking right compact data-only drawer (map view only, collapsed when unselected) */}
          {map && effectiveView === 'map' && islet && (
            <aside
              aria-label={handbookName(islet.names, locale)}
              className="w-[380px] max-w-[44vw] shrink-0 border-l border-border bg-bg-canvas overflow-y-auto p-4"
            >
              <IsletDetails
                key={islet.id}
                islet={islet}
                visited={owned.has(islet.id)}
                compact
                getRegion={getRegion}
                onVisit={() => toggle(islet.id)}
                onSelect={selectIslet}
                onHighlight={showHighlight}
                onCloseDrawer={() => setSelected(null)}
                {...links}
              />
            </aside>
          )}
        </div>

        {/* Centered DialogFrame for Grid/List/Encounter islet details */}
        {effectiveView !== 'map' && islet && (
          <DialogFrame
            open
            onClose={() => setSelected(null)}
            title={handbookName(islet.names, locale)}
            width={760}
            closeLabel={t('common.close')}
          >
            <IsletDetails
              key={islet.id}
              islet={islet}
              visited={owned.has(islet.id)}
              getRegion={getRegion}
              onVisit={() => toggle(islet.id)}
              onSelect={selectIslet}
              onHighlight={showHighlight}
              {...links}
            />
          </DialogFrame>
        )}
      </HandbookModal>
    );
  }

  // Modal fallback (preserves 100% of upstream modal/test behavior)
  return (
    <HandbookModal
      open={open}
      onClose={onClose}
      onBack={selected ? () => setSelected(null) : undefined}
      title={t('handbook.starsea')}
      saveFailed={saveFailed}
    >
      <div className="space-y-4">
        {!detailMode && (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <HandbookSearch
                value={query}
                onChange={(value) => {
                  setQuery(value);
                  setSelected(null);
                }}
              />
              <HandbookChoice
                value={effectiveView}
                label={t('handbook.layout')}
                onChange={(next) => {
                  setView(next);
                  setSelected(null);
                }}
                options={(map ? (['map', 'grid', 'list'] as const) : (['grid', 'list'] as const)).map(
                  (id) => ({ id, label: t(`handbook.${id}`) }),
                )}
              />
            </div>
            <HandbookChoice
              value={region}
              onChange={changeRegion}
              label={t('handbook.labels.area')}
              options={[...regions.map((entry) => entry.id), 'encounter'].map((id) => ({
                id,
                label: `${getRegion(id)} (${filterIslets(id, '').length})`,
              }))}
            />
            <p className="text-sm text-text-secondary">
              {t('handbook.visitedCount', {
                count: fullRegion.filter((item) => owned.has(item.id)).length,
                total: fullRegion.length,
              })}
            </p>
          </>
        )}
        {highlightCreature && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-accent/10 p-3 text-sm">
            {t('handbook.highlighting', {
              name: handbookName(highlightCreature.names, locale),
              count: highlighted.size,
            })}
            <button type="button" className={handbookControl} onClick={() => setHighlight(null)}>
              {t('handbook.clear')}
            </button>
          </div>
        )}
        {!detailMode &&
          (map && effectiveView === 'map' ? (
            <>
              {!map.verified && (
                <p className="text-sm text-text-secondary">{t('handbook.coordinatesPending')}</p>
              )}
              <StarseaMap
                map={map}
                regionId={region}
                name={getRegion(region)}
                stationLabel={t('handbook.station')}
                islets={visible}
                selected={selected}
                visited={owned}
                highlighted={highlighted}
                getName={(item) => handbookName(item.names, locale)}
                getRegion={getRegion}
                onSelect={(id) => {
                  setSelected(id);
                  requestAnimationFrame(() =>
                    document.getElementById(detailSectionId)?.scrollIntoView({ block: 'nearest' }),
                  );
                }}
                onGate={changeRegion}
              />
            </>
          ) : (
            <div className={effectiveView === 'grid' ? handbookGrid : 'space-y-2'}>
              {visible.map((item) => (
                <HandbookCard
                  key={item.id}
                  name={handbookName(item.names, locale)}
                  icon={starItems[item.specialties[0]?.itemId]?.['zh-CN'] ?? item.names['zh-CN']}
                  layout={effectiveView === 'list' ? 'list' : 'grid'}
                  badge={
                    highlighted.has(item.id)
                      ? t('handbook.highlightMap')
                      : t(`handbook.labels.${item.type}`, { defaultValue: item.type })
                  }
                  subtitle={t('handbook.creatureCount', { count: getIsletCreatureCount(item) })}
                  onOpen={() => setSelected(item.id)}
                  mark={{
                    checked: owned.has(item.id),
                    label: `${t('handbook.markVisited')} · ${handbookName(item.names, locale)}`,
                    onToggle: () => toggle(item.id),
                  }}
                />
              ))}
            </div>
          ))}
        {!detailMode && !visible.length && (
          <p className="text-sm text-text-secondary">{t('handbook.noResults')}</p>
        )}
        {islet && (
          <div id={detailSectionId}>
            <IsletDetails
              key={islet.id}
              islet={islet}
              visited={owned.has(islet.id)}
              getRegion={getRegion}
              onVisit={() => toggle(islet.id)}
              onSelect={selectIslet}
              onHighlight={showHighlight}
              {...links}
            />
          </div>
        )}
      </div>
    </HandbookModal>
  );
}
