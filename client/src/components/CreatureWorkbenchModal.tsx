import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { useHandbookProgress } from '@/hooks/useHandbookProgress';
import { handbookName } from '@/utils/handbook';
import {
  creatureAreas,
  creatureById,
  creatureInArea,
  creatureKinds,
  creatures,
  creatureSets,
  filterCreatures,
  type CreatureFilters,
} from '@/utils/handbookCreatures';
import { isletsForCreature } from '@/utils/handbookStarsea';
import { DialogFrame } from './ui/DialogFrame';
import {
  HandbookCard,
  HandbookChoice,
  HandbookHero,
  HandbookLayoutToggle,
  HandbookLink,
  HandbookModal,
  HandbookSearch,
  HandbookSection,
  handbookControl,
  handbookGrid,
  type HandbookLayout,
} from './handbook/HandbookUI';

const IDS = new Set(creatureById.keys());
const PAGE_SIZE = 36;
const FILTER_OPTIONS = {
  progress: ['all', 'missing', 'owned'],
  season: ['any', 'spring', 'summer', 'autumn', 'winter'],
  time: ['any', 'day', 'night'],
  weather: ['any', 'rain', 'snow'],
  rank: ['any', '1', '2', '3'],
} as const;

interface Props {
  open: boolean;
  onClose: () => void;
  variant?: 'modal' | 'page';
  backBanner?: ReactNode;
  initialCreatureId?: string | null;
  onJumpToStarsea?: (isletId: string, highlightCreatureId?: string) => void;
}

export function CreatureWorkbenchModal({
  open,
  onClose,
  variant = 'modal',
  backBanner,
  initialCreatureId,
  onJumpToStarsea,
}: Props) {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? i18n.language;
  const isPage = variant === 'page';
  const [id, setId] = useState(initialCreatureId);
  const [layout, setLayout] = useState<HandbookLayout>('grid');
  const [page, setPage] = useState(0);
  const { owned, toggle, mark, saveFailed } = useHandbookProgress(
    'maapetit-creature-owned-v1',
    IDS,
    open,
  );
  const [filters, setFilters] = useState<CreatureFilters>(() => {
    const target = initialCreatureId ? creatureById.get(initialCreatureId) : undefined;
    const area = target ? creatureAreas.find((a) => creatureInArea(target, a)) : undefined;
    return {
      area: area ?? 'hexia',
      kind: 'all',
      query: '',
      progress: 'all',
      season: 'any',
      time: 'any',
      weather: 'any',
      rank: 'any',
    };
  });

  // Sync deep-link target when reopening or jumping across modules
  useEffect(() => {
    if (!open || initialCreatureId === undefined) return;
    setId(initialCreatureId);
    if (initialCreatureId) {
      const target = creatureById.get(initialCreatureId);
      const area = target ? creatureAreas.find((a) => creatureInArea(target, a)) : undefined;
      if (area) {
        setFilters((prev) => ({ ...prev, area }));
      }
    }
  }, [open, initialCreatureId]);

  const creature = id ? creatureById.get(id) : undefined;
  const label = (value: string) => t(`handbook.labels.${value}`, { defaultValue: value });
  const visible = useMemo(() => filterCreatures(filters, owned), [filters, owned]);
  const counts = useMemo(
    () =>
      creatureAreas.map((area) => ({
        area,
        count: filterCreatures({ ...filters, area }, owned).length,
      })),
    [filters, owned],
  );
  const maxPage = Math.max(0, Math.ceil(visible.length / PAGE_SIZE) - 1);
  const shownPage = Math.min(page, maxPage);
  const set = creature?.set ? creatureSets.get(creature.set) : undefined;
  const members = set ? creatures.filter((item) => item.set === set.id) : [];
  const collected = members.filter((item) => owned.has(item.id)).length;
  const encounterIslets = creature ? isletsForCreature(creature.id) : [];

  function change<K extends keyof CreatureFilters>(key: K, value: CreatureFilters[K]) {
    setFilters((previous) => ({ ...previous, [key]: value }));
    setPage(0);
  }

  const detailContent = creature && (
    <div key={creature.id} className="space-y-4">
      <HandbookHero
        name={handbookName(creature.names, language)}
        icon={creature.names['zh-CN']}
        tone={creature.kind === 'fish' ? 'accent' : creature.kind === 'shore' ? 'warning' : 'success'}
        caption={`${creature.names.en} · ${creature.names['zh-TW']}`}
      >
        <p className="text-sm">
          {label(creature.kind)} · {'★'.repeat(creature.rank)}
          {creature.size?.length ? ` · ${creature.size.map((size) => size.toFixed(2)).join('–')} cm` : ''}
          {creature.price != null ? ` · ${t('handbook.price', { price: creature.price })}` : ''}
        </p>
        <p className="text-sm text-text-secondary">
          {creature.description && handbookName(creature.description, language)}
        </p>
        {creature.highlights.length > 0 && (
          <p className="rounded-[8px] border border-accent/35 bg-[var(--mp-accent-soft)] p-2 text-sm text-text-primary">
            {creature.highlights.join(' · ')}
          </p>
        )}
        <button
          type="button"
          onClick={() => toggle(creature.id)}
          aria-pressed={owned.has(creature.id)}
          className={handbookControl}
        >
          {t(owned.has(creature.id) ? 'handbook.labels.owned' : 'handbook.markOwned')}
        </button>
      </HandbookHero>

      <HandbookSection title={t('handbook.conditions')}>
        <dl className="grid grid-cols-2 gap-2 md:grid-cols-5">
          {(
            [
              ['area', label(creature.where), false],
              ['habitat', label(creature.habitat), false],
              [
                'season',
                creature.seasons.map(label).join(' · ') || label('yearRound'),
                creature.seasons.length > 0,
              ],
              [
                'time',
                label(creature.time === 'all' ? 'allDay' : creature.time),
                creature.time !== 'all',
              ],
              [
                'weather',
                label(creature.weather === 'all' ? 'anyWeather' : creature.weather),
                creature.weather !== 'all',
              ],
            ] as const
          ).map(([field, value, limited]) => (
            <div
              key={field}
              className={clsx(
                'rounded-[8px] border p-2.5',
                limited
                  ? 'border-accent/45 bg-[var(--mp-accent-soft)]'
                  : 'border-border bg-bg-canvas',
              )}
            >
              <dt className="text-xs text-text-secondary">{label(field)}</dt>
              <dd className="mt-0.5 text-sm font-semibold text-text-primary">{value}</dd>
            </div>
          ))}
        </dl>
        <p className="text-sm">{creature.sources.join(' · ')}</p>
        <p className="text-xs text-text-secondary">{t('handbook.conditionsHint')}</p>
      </HandbookSection>

      {set && (
        <HandbookSection title={`${t('handbook.collection')} · ${handbookName(set.names, language)}`}>
          <p className="text-sm">
            {t('handbook.collectedCount', { count: collected, total: members.length })}
          </p>
          <progress
            className="h-2 w-full accent-accent"
            aria-label={t('handbook.collection')}
            value={collected}
            max={members.length}
          />
          <div className="flex flex-wrap gap-2">
            {members.map((item) => (
              <HandbookLink
                key={item.id}
                icon={item.names['zh-CN']}
                active={item.id === id}
                onClick={() => setId(item.id)}
              >
                {handbookName(item.names, language)} {owned.has(item.id) && '✓'}
              </HandbookLink>
            ))}
          </div>
        </HandbookSection>
      )}

      {encounterIslets.length > 0 && (
        <HandbookSection title={t('handbook.starsea')}>
          <div className="flex flex-wrap gap-2">
            {encounterIslets.map((islet) => (
              <HandbookLink
                key={islet.id}
                onClick={onJumpToStarsea && (() => onJumpToStarsea(islet.id, creature.id))}
              >
                {handbookName(islet.names, language)} ›
              </HandbookLink>
            ))}
          </div>
        </HandbookSection>
      )}
    </div>
  );

  return (
    <HandbookModal
      open={open}
      onClose={onClose}
      variant={variant}
      backBanner={backBanner}
      onBack={!isPage && creature ? () => setId(null) : undefined}
      title={t('handbook.creatures')}
      saveFailed={saveFailed}
    >
      {!isPage && detailContent ? (
        detailContent
      ) : (
        <div className="flex-1 flex flex-col gap-4">
          {/* Unified 2-row filter bar (with 标记筛选结果 visible on both grid & list) */}
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <HandbookChoice
                value={filters.area}
                onChange={(value) => change('area', value)}
                label={label('area')}
                options={counts.map(({ area, count }) => ({
                  id: area,
                  label: `${label(area)} (${count})`,
                }))}
              />
              <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[240px] justify-end">
                <HandbookSearch
                  value={filters.query}
                  onChange={(value) => change('query', value)}
                />
                <HandbookLayoutToggle value={layout} onChange={setLayout} />
                {visible.length > 0 && (
                  <button
                    type="button"
                    className={handbookControl}
                    onClick={() =>
                      mark(
                        visible.map((item) => item.id),
                        visible.some((item) => !owned.has(item.id)),
                      )
                    }
                  >
                    {t(
                      visible.every((item) => owned.has(item.id))
                        ? 'handbook.unmarkAll'
                        : 'handbook.markAll',
                    )}
                  </button>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <HandbookChoice
                value={filters.kind}
                onChange={(value) => change('kind', value)}
                label={t('handbook.category')}
                options={(['all', ...creatureKinds] as const).map((kind) => ({
                  id: kind,
                  label: label(kind),
                }))}
              />
              <div className="flex flex-wrap items-center gap-1.5">
                {(Object.keys(FILTER_OPTIONS) as (keyof typeof FILTER_OPTIONS)[]).map((key) => (
                  <select
                    key={key}
                    aria-label={key === 'progress' ? t('handbook.progress') : label(key)}
                    className={clsx(handbookControl, '!py-1 !px-2 text-xs')}
                    value={filters[key]}
                    onChange={(event) =>
                      change(key, event.target.value as CreatureFilters[typeof key])
                    }
                  >
                    {FILTER_OPTIONS[key].map((value) => (
                      <option key={value} value={value}>
                        {key === 'progress' && value === 'all'
                          ? `${t('handbook.progress')}：${label(value)}`
                          : value === 'any'
                            ? `${label(key)}：${label(value)}`
                            : label(value)}
                      </option>
                    ))}
                  </select>
                ))}
              </div>
            </div>
            <p className="text-xs text-text-muted">{t('handbook.sharedPlanets')}</p>
          </div>

          {visible.length ? (
            <div className={layout === 'grid' ? handbookGrid : 'space-y-2'}>
              {visible.slice(shownPage * PAGE_SIZE, (shownPage + 1) * PAGE_SIZE).map((item) => (
                <HandbookCard
                  key={item.id}
                  name={handbookName(item.names, language)}
                  icon={item.names['zh-CN']}
                  layout={layout}
                  badge={
                    item.where === 'hexia'
                      ? label('onlyHexia')
                      : item.where === 'tafa'
                        ? label('onlyTafa')
                        : item.rank === 3
                          ? label('rare')
                          : label(item.kind)
                  }
                  subtitle={[
                    item.seasons.map(label).join(' · ') || label('yearRound'),
                    item.time !== 'all' && label(item.time),
                    item.weather !== 'all' && label(item.weather),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                  onOpen={() => setId(item.id)}
                  mark={{
                    checked: owned.has(item.id),
                    label: `${t('handbook.markOwned')} · ${handbookName(item.names, language)}`,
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

          {maxPage > 0 && (
            <nav
              aria-label={t('handbook.pagination')}
              className="mt-auto pt-3 border-t border-border flex flex-wrap items-center justify-center gap-3 text-sm"
            >
              <button
                className={clsx(handbookControl, 'disabled:opacity-40')}
                type="button"
                disabled={shownPage === 0}
                onClick={() => setPage(shownPage - 1)}
              >
                {t('handbook.previous')}
              </button>
              <span aria-live="polite" className="tabular-nums text-xs text-text-secondary">
                {shownPage + 1} / {maxPage + 1}
              </span>
              <button
                className={clsx(handbookControl, 'disabled:opacity-40')}
                type="button"
                disabled={shownPage >= maxPage}
                onClick={() => setPage(shownPage + 1)}
              >
                {t('handbook.next')}
              </button>
            </nav>
          )}
        </div>
      )}

      {isPage && detailContent && creature && (
        <DialogFrame
          open
          onClose={() => setId(null)}
          title={handbookName(creature.names, language)}
          width={760}
          closeLabel={t('common.close')}
        >
          {detailContent}
        </DialogFrame>
      )}
    </HandbookModal>
  );
}
