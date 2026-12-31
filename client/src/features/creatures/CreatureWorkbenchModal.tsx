import { SortControl } from '@/components/ui/SortControl';
import { useEffect, useRef, useState } from 'react';
import { creatureCollection, type CreatureFilters, type CreatureSortMode } from '@/records/creaturePlan';
import { areaForCreature, useCreatureBrowser } from './useCreatureBrowser';
import { useCreaturePlans } from './useCreaturePlans';
import { useTranslation } from 'react-i18next';
import { uiLanguage } from '@/i18n';
import { AccountPicker } from '@/components/ui/AccountPicker';
import { PageHeaderTabs } from '@/components/ui/PageFrame';
import clsx from 'clsx';
import { SelectDropdown } from '@/components/ui/SelectDropdown';
import { BookOpen, Pin, RotateCcw, Target } from 'lucide-react';
import { isMarked } from '@/records/marks';
import { useHandbookMarks } from '@/records/marks/store';
import { together, useRecordNotice } from '@/records/account/store';
import { creatureCardInfo } from '@/components/items/creatureCardInfo';
import { CreatureThumb, CreatureWhen } from '@/components/items/CreatureThumb';
import { ProgressSummary } from '@/components/ui/StatusBadge';
import { CreatureCard } from './CreatureCard';
import { CreatureAlbum } from './CreatureAlbum';
import { albumKindLabel, albumKinds } from '@/catalog/creatureAlbum';
import { AlbumControls } from '@/components/items/AlbumControls';
import { BackpackControls, BackpackLine, useBackpackEntry } from '@/components/items/BackpackControls';
import { loadBackpack, useBackpack } from '@/records/inventory/store';
import { HandbookBatchMarkButton } from '@/components/items/HandbookBatchMarkButton';
import { useOldMarksNotice } from '@/components/items/oldMarksNotice';
import { countText } from '@/utils/uiText';
import { handbookCreatureDescription, handbookName, isVietnameseLanguage } from '@/catalog/gameNames';
import {
  creatureById,
  creatureHandbook,
  creatureKinds,
  creatures,
  creatureStarseaScopes,
  creatureTimes,
  creatureWeathers,
  type CreatureAreaFilter,
  type CreatureMatchMode,
} from '@/catalog/handbookCreatures';
import { usesWikiCreatures } from '@/catalog/giftReactions';
import { isletsForCreature } from '@/catalog/handbookStarsea';
import { DialogFrame } from '@/components/ui/DialogFrame';
import { CreatureExcludeSection, CreatureExcludeTrigger } from './CreatureExcludeFilter';
import { CreaturePlannerPanel } from './CreaturePlannerPanel';
import { NeighborGiftSelect } from '@/components/items/NeighborGiftSelect';
import {
  HandbookChoice,
  HandbookFilterToggle,
  HandbookLayoutToggle,
  HandbookModal,
  HandbookProgressPill,
  HandbookSearch,
  HandbookTabLabel,
  HandbookSection,
  HandbookViewButton,
  handbookControl,
  handbookSelected,
  type HandbookLayout,
} from '@/components/ui/HandbookUI';
import { HandbookHero, HandbookLink } from '@/components/items/HandbookItem';

/** Creature catalog sources are published in Chinese; unknown ones are shown as-is. */
const HIGHLIGHT_LABELS: Readonly<Record<'zh-TW' | 'en' | 'ja' | 'ko' | 'vi', Readonly<Record<string, string>>>> = {
  'zh-TW': {
    可能有毒: '可能有毒',
    有毒: '有毒',
    有毒刺: '有毒刺',
    毒刺: '毒刺',
    毒性: '毒性',
  },
  en: {
    可能有毒: 'Possibly venomous',
    有毒: 'Venomous',
    有毒刺: 'Venomous spines',
    毒刺: 'Venomous spine',
    毒性: 'Toxic',
  },
  ja: {
    可能有毒: '毒がある可能性',
    有毒: '有毒',
    有毒刺: '毒針あり',
    毒刺: '毒針',
    毒性: '毒性あり',
  },
  ko: {
    可能有毒: '독이 있을 수 있음',
    有毒: '유독',
    有毒刺: '독가시 있음',
    毒刺: '독가시',
    毒性: '독성',
  },
  vi: {
    可能有毒: 'Có thể có độc',
    有毒: 'Có độc',
    有毒刺: 'Có gai độc',
    毒刺: 'Gai độc',
    毒性: 'Có độc tính',
  },
};

function localizeHighlight(tag: string, language: string): string {
  const lower = language.toLowerCase();
  if (lower === 'zh-cn') return tag;
  if (lower === 'zh-tw' || lower === 'zh-hk' || lower === 'zh-hant') return HIGHLIGHT_LABELS['zh-TW'][tag] ?? tag;
  if (lower.startsWith('zh')) return tag;
  if (isVietnameseLanguage(language)) return HIGHLIGHT_LABELS.vi[tag] ?? tag;
  if (lower.startsWith('ja')) return HIGHLIGHT_LABELS.ja[tag] ?? tag;
  if (lower.startsWith('ko')) return HIGHLIGHT_LABELS.ko[tag] ?? tag;
  return HIGHLIGHT_LABELS.en[tag] ?? tag;
}

const SOURCE_LABEL_KEYS: Record<string, string> = {
  钓鱼: 'sourceFishing', 捕虫: 'sourceBugCatching', 赶海: 'sourceClamming',
  海岸区域捕获: 'sourceCoastalCatch', 河域钓取: 'sourceRiverFishing', 海域钓取: 'sourceSeaFishing',
};

const FILTER_OPTIONS = {
  progress: ['all', 'missing', 'owned'],
  time: ['any', ...creatureTimes],
  weather: ['any', ...creatureWeathers],
  rank: ['any', '1', '2', '3'],
} as const;

/** 收进「高级筛选」的几项，另外还有友邻和情景池子 */
const MORE_FILTERS = ['time', 'weather', 'rank'] as const;

const MATCH_MODE_OPTIONS: readonly CreatureMatchMode[] = ['pool', 'exclusive'];
const SORT_OPTIONS: readonly CreatureSortMode[] = ['default', 'missingFirst', 'rankDesc', 'priceDesc'];

const SELECT_CLASS =
  'h-8 rounded-md border border-border bg-bg-elevated px-2.5 text-xs text-text-primary hover:border-border-strong transition-colors';

type WorkbenchMode = 'browse' | 'planner';

interface Props {
  open: boolean;
  onClose: () => void;
  navigationBack?: () => void;
  variant?: 'modal' | 'page';
  initialCreatureId?: string | null;
  jumpSeq?: number;
  onJumpToStarsea?: (isletId: string, highlightCreatureId?: string) => void;
}

export function CreatureWorkbenchModal({
  open,
  onClose,
  navigationBack,
  variant = 'modal',
  initialCreatureId,
  jumpSeq,
  onJumpToStarsea,
}: Props) {
  const { t, i18n } = useTranslation();
  const language = uiLanguage(i18n.resolvedLanguage ?? i18n.language);
  const isPage = variant === 'page';
  const [mode, setMode] = useState<WorkbenchMode>('browse');
  const [id, setId] = useState(initialCreatureId);
  const [layout, setLayout] = useState<HandbookLayout | 'album'>('grid');
  const [albumMode, setAlbumMode] = useState<'detailed' | 'compact'>('detailed');
  const inAlbum = layout === 'album';
  const [moreOpen, setMoreOpen] = useState(false);
  const { marked: owned, toggle, mark, notice, otherAccount } = useHandbookMarks(
    creatureHandbook,
    open,
    (creatureId) => {
      const creature = creatureById.get(creatureId);
      return creature ? handbookName(creature.names, language) : undefined;
    },
  );
  const backpackNotice = useRecordNotice(useBackpack);
  const oldMarks = useOldMarksNotice();

  const {
    filters, change, resetAllFilters, hasNonDefaultFilters, excludeControls, currentSeason, liveTime, followTime,
    habitatOptions, sortedIslets, selectedIsletId, selectIslet, neighborGift, giftCounts, selectGift,
    visible, poolSummary, counts, pageItems, maxPage, shownPage, setPage,
  } = useCreatureBrowser(open, language, owned, inAlbum, initialCreatureId);
  const {
    plannerArea, setPlannerArea, targetIds, pinnedPlans, plannerBadgeCount, toggleTarget, addTargets,
    removeTargets, togglePinPlan, clearTargets, clearPinnedPlans, currentScenarioPinned, atLimit, toggleScenario,
  } = useCreaturePlans(filters, selectedIsletId, owned);

  const lastAppliedJumpSeqRef = useRef<number>(0);
  const initializedModalRef = useRef(false);

  // Sync deep-link target when reopening or jumping across modules
  useEffect(() => {
    if (!open) return;
    if (isPage && jumpSeq !== undefined) {
      if (jumpSeq === 0 || jumpSeq === lastAppliedJumpSeqRef.current) return;
      lastAppliedJumpSeqRef.current = jumpSeq;
    } else if (!isPage) {
      if (initializedModalRef.current) return;
      initializedModalRef.current = true;
    }
    if (initialCreatureId === undefined) return;
    setId(initialCreatureId);
    const area = areaForCreature(initialCreatureId);
    if (area && filters.area !== 'all' && filters.area !== area) change('area', area);
  }, [open, isPage, jumpSeq, initialCreatureId]);

  const creature = id ? creatureById.get(id) : undefined;
  const label = (value: string) => t(`handbook.labels.${value}`, { defaultValue: value });

  const kinds = inAlbum ? albumKinds : creatureKinds;
  const kindOptions = (['all', ...kinds] as const).map((kind) => ({
    id: kind,
    label: inAlbum && kind !== 'all' ? t(albumKindLabel[kind]) : label(kind),
  }));
  const { set, total, collected, linkedMembers } = creatureCollection(
    creature, owned, inAlbum, mode === 'planner' ? null : currentSeason,
  );
  const encounterIslets = creature ? isletsForCreature(creature.id) : [];
  const isOwned = creature ? isMarked(owned, creature.id) : null;
  const isCreatureTargeted = creature ? targetIds.includes(creature.id) : false;
  const inBag = useBackpackEntry(creature?.id ?? null);
  useEffect(() => {
    if (open) void loadBackpack();
  }, [open]);

  function openPlannerForCreature(creatureId: string) {
    addTargets([creatureId]);
    setId(null);
    setMode('planner');
  }

  const moreCount = MORE_FILTERS.filter((key) => filters[key] !== 'any' && !(key === 'time' && followTime)).length
    + Number(neighborGift.neighbor !== null) + Number((filters.matchMode ?? 'pool') !== 'pool');
  const optionFilter = (key: keyof typeof FILTER_OPTIONS) => (
    <SelectDropdown
      key={key}
      ariaLabel={key === 'progress' ? t('handbook.progress') : label(key)}
      // 还不知道收集了哪些时，这一项不起作用
      disabled={key === 'progress' && !owned}
      value={key === 'progress' && !owned ? 'all' : filters[key]}
      onChange={(val) => change(key, val as CreatureFilters[typeof key])}
      onReselect={key === 'time' && followTime ? (val) => change('time', val) : undefined}
      align="start"
      minMenuWidth={132}
      triggerClassName={SELECT_CLASS}
      options={FILTER_OPTIONS[key].map((value) => ({
        value,
        label:
          key === 'progress' && value === 'all'
            ? `${t('handbook.progress')}：${label(value)}`
            : value === 'any'
              ? `${label(key)}：${label(value)}`
              : label(value),
      }))}
    />
  );
  const areaLabel = (area: CreatureAreaFilter) => (area === 'all' ? label('allAreas') : label(area));

  const detailContent = creature && (
    <div key={creature.id} className="space-y-4">
      <HandbookHero
        name={isPage ? undefined : handbookName(creature.names, language)}
        icon={creature.names['zh-CN']}
        thumb={(
          <CreatureThumb
            item={creature}
            checked={isOwned}
            onToggle={() => toggle(creature.id, handbookName(creature.names, language))}
            className="size-20 p-1"
          />
        )}
        tone={creature.kind === 'fish' ? 'accent' : creature.kind === 'shore' ? 'warning' : 'success'}
      >
        <p className="text-sm">
          {label(creature.kind)}
          {creature.size?.length ? ` · ${creature.size.map((size) => size.toFixed(2)).join('–')} cm` : ''}
          {creature.price != null ? ` · ${t('handbook.price', { price: creature.price })}` : ''}
        </p>
        <p className="text-sm text-text-secondary">
          {creature.description && handbookCreatureDescription(creature.id, creature.description, language)}
        </p>
        {creature.highlights.length > 0 && (
          <p className="rounded-md border border-accent/35 bg-[var(--mp-accent-soft)] p-2 text-sm text-text-primary">
            {creature.highlights.map((h) => localizeHighlight(h, language)).join(' · ')}
          </p>
        )}
        <BackpackLine entry={inBag} />
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => toggle(creature.id, handbookName(creature.names, language))}
            aria-pressed={isOwned ?? undefined}
            disabled={isOwned === null}
            className="mp-btn mp-btn-sm"
          >
            {t(isOwned ? 'handbook.labels.owned' : 'handbook.markOwned')}
          </button>
          <button
            type="button"
            onClick={() => toggleTarget(creature.id)}
            aria-pressed={isCreatureTargeted}
            className={clsx(
              'mp-btn mp-btn-sm',
              isCreatureTargeted && handbookSelected,
            )}
          >
            <Target size={14} />
            <span>{t(isCreatureTargeted ? 'handbook.removeTarget' : 'handbook.addTarget')}</span>
          </button>
          <button
            type="button"
            onClick={() => openPlannerForCreature(creature.id)}
            className="mp-btn mp-btn-sm mp-btn-primary"
          >
            <span>{t('handbook.planForCreature')} →</span>
          </button>
        </div>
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
                'rounded-md border p-2.5',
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
        <p className="text-sm">{creature.sources.map((source) => label(SOURCE_LABEL_KEYS[source] ?? source)).join(' · ')}</p>
      </HandbookSection>

      {set && (
        <HandbookSection title={`${t('handbook.collection')} · ${handbookName(set.names, language)}`}>
          <ProgressSummary label={t('handbook.labels.owned')} current={collected} total={total} />
          <div className="flex flex-wrap gap-2">
            {linkedMembers.map((item) => (
              <HandbookLink
                key={item.id}
                icon={item.names['zh-CN']}
                active={item.id === id}
                onClick={() => setId(item.id)}
              >
                {handbookName(item.names, language)} {isMarked(owned, item.id) && '✓'}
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

  const modeOptions: ReadonlyArray<{ id: WorkbenchMode; label: string; count?: number }> = [
    { id: 'browse', label: t('handbook.creatureBrowseTab') },
    {
      id: 'planner',
      label: t('handbook.creaturePlannerTab'),
      count: plannerBadgeCount,
    },
  ];

  const modeChoice = (
    <HandbookChoice
      value={mode}
      onChange={setMode}
      label={t('handbook.creatures')}
      options={modeOptions.map(({ id: mode, label: name, count }) => ({ id: mode, label: count ? `${name} (${count})` : name }))}
    />
  );
  const modeNavigation = (
    <PageHeaderTabs
      overflowLabel={t('common.more')}
      ariaLabel={t('handbook.creatures')}
      activeId={mode}
      items={modeOptions.map((option) => ({ id: option.id, content: <HandbookTabLabel label={option.label} count={option.count} /> }))}
      layoutKey={modeOptions.map((option) => `${option.label}${option.count ?? ''}`).join('|')}
      onSelect={setMode}
    />
  );

  return (
    <HandbookModal
      open={open}
      onClose={onClose}
      variant={variant}
      navigationBack={navigationBack}
      onBack={!isPage && creature ? () => setId(null) : undefined}
      title={t('handbook.creatures')}
      notices={[...together([notice, backpackNotice]), oldMarks]}
      tabKey={mode}
      navigation={isPage ? modeNavigation : undefined}
      account={otherAccount && <AccountPicker {...otherAccount} />}
      context={
        isPage ? (
          <HandbookProgressPill
            label={t('handbook.creatureCollectionPill', '生物收集')}
            current={owned && owned.size}
            total={creatures.length}
          />
        ) : undefined
      }
      actions={isPage ? <><BackpackControls section="creatures" /><AlbumControls /></> : undefined}
    >
      {!isPage && detailContent ? (
        detailContent
      ) : (
        <div className="flex-1 flex flex-col gap-4">
          {!isPage && otherAccount && <AccountPicker {...otherAccount} />}
          {!isPage && modeChoice}

          {mode === 'planner' ? (
            <CreaturePlannerPanel
              language={language}
              area={plannerArea}
              onAreaChange={setPlannerArea}
              owned={owned}
              targetIds={targetIds}
              pinnedPlans={pinnedPlans}
              onToggleTarget={toggleTarget}
              onAddTargets={addTargets}
              onRemoveTargets={removeTargets}
              onClearTargets={clearTargets}
              onToggleOwned={(creatureId) => {
                const target = creatureById.get(creatureId);
                toggle(creatureId, target ? handbookName(target.names, language) : undefined);
              }}
              onOpenCreature={(creatureId) => setId(creatureId)}
              onTogglePinPlan={togglePinPlan}
              onClearPinnedPlans={clearPinnedPlans}
              onJumpToStarsea={onJumpToStarsea}
            />
          ) : (
            <>
              <div className="mp-surface px-3.5 py-3 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  {!isPage ? (
                    <HandbookChoice
                      value={filters.area}
                      onChange={(value) => change('area', value)}
                      label={label('area')}
                      options={counts.map(({ area, count }) => ({
                        id: area,
                        label: `${areaLabel(area)} (${count})`,
                      }))}
                    />
                  ) : (
                    <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[260px]">
                      <HandbookSearch
                        value={filters.query}
                        onChange={(value) => change('query', value)}
                        placeholder={t('handbook.creatureSearchPlaceholder')}
                      />
                      <HandbookChoice
                        value={filters.kind}
                        onChange={(value) => change('kind', value)}
                        label={t('handbook.category')}
                        options={kindOptions}
                      />
                    </div>
                  )}
                  <div className="flex flex-wrap items-center gap-2 justify-end">
                    {!isPage && (
                      <HandbookSearch
                        value={filters.query}
                        onChange={(value) => change('query', value)}
                      />
                    )}
                    {visible.length > 0 && (
                      <button
                        type="button"
                        disabled={atLimit}
                        data-mp-tooltip={
                          atLimit
                            ? t('handbook.compareLimitHint')
                            : undefined
                        }
                        onClick={toggleScenario}
                        className={clsx(
                          'mp-btn mp-btn-sm',
                          currentScenarioPinned &&
                            handbookSelected,
                        )}
                      >
                        <Pin size={13} />
                        <span>
                          {t(
                            currentScenarioPinned
                              ? 'handbook.pinnedToCompare'
                              : 'handbook.pinCurrentScenario',
                          )}
                        </span>
                      </button>
                    )}
                    <HandbookBatchMarkButton
                      ids={visible.map((item) => item.id)}
                      owned={owned}
                      onApply={mark}
                    />
                    <HandbookLayoutToggle value={layout === 'album' ? null : layout} onChange={setLayout}>
                      <HandbookViewButton
                        label={t('handbook.creatureAlbum')}
                        active={layout === 'album'}
                        onClick={() => setLayout('album')}
                      >
                        <BookOpen size={14} />
                      </HandbookViewButton>
                    </HandbookLayoutToggle>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 border-t border-border/60 pt-2.5">
                  {!isPage && (
                    <HandbookChoice
                      value={filters.kind}
                      onChange={(value) => change('kind', value)}
                      label={t('handbook.category')}
                      options={kindOptions}
                    />
                  )}

                  {isPage && (
                    <SelectDropdown
                      ariaLabel={label('area')}
                      value={filters.area}
                      onChange={(value) => change('area', value as CreatureAreaFilter)}
                      align="start"
                      minMenuWidth={150}
                      triggerClassName={SELECT_CLASS}
                      options={counts.map(({ area, count }) => ({
                        value: area,
                        label: `${areaLabel(area)} (${count})`,
                      }))}
                    />
                  )}
                  <SelectDropdown
                    ariaLabel={label('habitat')}
                    value={filters.habitat ?? 'any'}
                    onChange={(val) => change('habitat', val)}
                    align="start"
                    minMenuWidth={150}
                    triggerClassName={SELECT_CLASS}
                    options={[
                      { value: 'any', label: `${label('habitat')}：${label('any')}` },
                      ...habitatOptions.map((habitat) => ({ value: habitat, label: label(habitat) })),
                    ]}
                  />

                  {filters.area === 'starsea' && (
                    <>
                      <SelectDropdown
                        ariaLabel={t('handbook.starseaRegionFilter')}
                        value={filters.starseaScope ?? 'any'}
                        onChange={(val) => change('starseaScope', val)}
                        align="start"
                        minMenuWidth={150}
                        triggerClassName={SELECT_CLASS}
                        options={creatureStarseaScopes.map((scope) => ({
                          value: scope,
                          label: scope === 'any'
                            ? `${t('handbook.starseaRegionFilter')}：${label(scope)}`
                            : label(scope),
                        }))}
                      />
                      <SelectDropdown
                        ariaLabel={t('handbook.starseaIsletFilter')}
                        value={selectedIsletId}
                        onChange={selectIslet}
                        align="start"
                        minMenuWidth={160}
                        triggerClassName={SELECT_CLASS}
                        options={[
                          { value: 'any', label: t('handbook.allIslets') },
                          ...sortedIslets.map((islet) => ({
                            value: islet.id,
                            label: handbookName(islet.names, language),
                          })),
                        ]}
                      />
                    </>
                  )}

                  {optionFilter('progress')}
                  <HandbookFilterToggle open={moreOpen} count={moreCount} onToggle={() => setMoreOpen((open) => !open)} data-creature-filters-toggle />

                  {!inAlbum && (
                    <SortControl
                      ariaLabel={t('handbook.sortBy')}
                      value={filters.sortBy ?? 'default'}
                      onChange={(val) => change('sortBy', val)}
                      options={SORT_OPTIONS.map((value) => ({
                        value,
                        label: t(
                          value === 'default'
                            ? 'handbook.sortDefault'
                            : value === 'missingFirst'
                              ? 'handbook.sortMissingFirst'
                              : value === 'rankDesc'
                                ? 'handbook.sortRankDesc'
                                : 'handbook.sortPriceDesc',
                        ),
                      }))}
                    />
                  )}

                  <button
                    type="button"
                    className={clsx('mp-btn mp-btn-sm', followTime && 'mp-btn-selected')}
                    aria-pressed={followTime}
                    onClick={() => change('time', followTime ? 'any' : 'current')}
                  >
                    <span>{t('handbook.currentTimeFilter')}</span>
                    <span className="text-caption opacity-75">{label(liveTime)}</span>
                  </button>

                  <CreatureExcludeTrigger
                    open={excludeControls.excludeOpen}
                    count={excludeControls.exclusionCount}
                    onToggleOpen={excludeControls.toggleExcludeOpen}
                  />

                  {hasNonDefaultFilters && (
                    <button
                      type="button"
                      onClick={resetAllFilters}
                      className="mp-btn mp-btn-sm"
                    >
                      <RotateCcw size={13} />
                      <span>{t('handbook.resetFilters')}</span>
                    </button>
                  )}
                </div>

                {moreOpen && (
                  <div className="flex flex-wrap items-center gap-1.5 border-t border-border/60 pt-2.5">
                    {MORE_FILTERS.map(optionFilter)}
                    <NeighborGiftSelect
                      value={neighborGift}
                      counts={giftCounts}
                      triggerClassName={SELECT_CLASS}
                      onChange={selectGift}
                    />
                    <SelectDropdown
                      ariaLabel={t('handbook.matchMode')}
                      className="max-w-full"
                      value={filters.matchMode ?? 'pool'}
                      onChange={(val) => change('matchMode', val as CreatureMatchMode)}
                      align="start"
                      minMenuWidth={140}
                      triggerClassName={SELECT_CLASS}
                      options={MATCH_MODE_OPTIONS.map((value) => ({
                        value,
                        label: t(value === 'pool' ? 'handbook.matchPool' : 'handbook.matchExclusive'),
                      }))}
                    />
                  </div>
                )}

                <CreatureExcludeSection
                  open={excludeControls.excludeOpen}
                  exclusions={excludeControls.activeExclusions}
                  dimensions={excludeControls.dimensions}
                  onToggle={excludeControls.toggleExclude}
                  onClear={excludeControls.clearExclusions}
                  variant="browse"
                />

                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-text-secondary tabular-nums">
                    <span aria-live="polite" className="font-medium text-text-primary">
                      {t('handbook.currentSeason', { season: label(currentSeason) })}
                    </span>
                    {t('handbook.poolSummary', {
                      total: poolSummary.totalCount,
                      missing: countText(poolSummary.missingCount),
                      rare: poolSummary.rareCount,
                      avgPrice: poolSummary.avgPrice,
                    })}
                  </p>
                  {inAlbum && (
                    <HandbookChoice
                      label={t('handbook.creatureAlbum')}
                      value={albumMode}
                      onChange={setAlbumMode}
                      options={[
                        { id: 'detailed', label: t('handbook.albumDetailed') },
                        { id: 'compact', label: t('handbook.albumCompact') },
                      ]}
                    />
                  )}
                  {owned && <p className="text-text-secondary" data-collect-icon-hint>{t('handbook.collectIconHint', { state: label('owned') })}</p>}
                </div>
              </div>

              {neighborGift.neighbor && usesWikiCreatures(neighborGift.neighbor) && (
                <p className="text-caption text-text-muted" data-neighbor-beetles>{t('handbook.neighborBeetles')}</p>
              )}

              {visible.length ? (
                inAlbum ? (
                  <CreatureAlbum
                    detailed={albumMode === 'detailed'}
                    visible={visible}
                    owned={owned}
                    onOpen={setId}
                    onToggle={(creatureId) => {
                      const target = creatureById.get(creatureId);
                      toggle(creatureId, target ? handbookName(target.names, language) : undefined);
                    }}
                  />
                ) : layout === 'list' ? (
                  <div className="@container w-full" data-creature-list-stage="true">
                    <div className="hidden @[940px]:grid @[940px]:grid-cols-[262px_150px_minmax(0,1fr)_96px] @[1120px]:grid-cols-[292px_172px_minmax(0,1fr)_110px] @[1400px]:grid-cols-[332px_196px_minmax(0,1fr)_124px] items-center gap-3 @[1120px]:gap-3.5 @[1400px]:gap-5 px-3.5 @[1120px]:px-4 @[1400px]:px-5 pt-0.5 pb-1.5 text-caption font-semibold text-text-muted">
                      <span>{t('handbook.living.name')}</span>
                      <span>{label('habitat')}</span>
                      <span>{t('handbook.conditions')}</span>
                      <span className="text-right">{t('handbook.creatureColPrice')}</span>
                    </div>
                    <div className="flex flex-col gap-3 @[940px]:gap-2">
                      {pageItems.map((item) => {
                        const displayName = handbookName(item.names, language);
                        const { locText } = creatureCardInfo(item, language, t);

                        return (
                          <article
                            key={item.id}
                            data-creature-list-row={item.id}
                            className="relative min-w-0 mp-surface hover:border-border-strong transition-colors py-3.5 px-4 @[940px]:py-2.5 @[940px]:px-3.5 @[1120px]:px-4 @[1400px]:px-5 flex flex-col gap-3 @[940px]:grid @[940px]:grid-cols-[262px_150px_minmax(0,1fr)_96px] @[1120px]:grid-cols-[292px_172px_minmax(0,1fr)_110px] @[1400px]:grid-cols-[332px_196px_minmax(0,1fr)_124px] @[940px]:items-center @[940px]:gap-3 @[1120px]:gap-3.5 @[1400px]:gap-5"
                          >
                            <div className="flex items-center gap-4 @[940px]:gap-3 min-w-0">
                              <CreatureThumb
                                item={item}
                                checked={isMarked(owned, item.id)}
                                onToggle={() => toggle(item.id, displayName)}
                                className="size-[72px] p-1 @[940px]:size-[50px] @[1120px]:size-[54px] @[1400px]:size-[58px] @[940px]:p-[3px]"
                              />
                              <div className="flex-1 min-w-0 pt-[1px] flex flex-col gap-[5px]">
                                <button
                                  type="button"
                                  onClick={() => setId(item.id)}
                                  className="text-heading @[940px]:text-heading font-bold @[940px]:leading-5 text-text-primary pr-3.5 @[940px]:pr-0 truncate text-left after:absolute after:inset-0 after:rounded-panel"
                                >
                                  {displayName}
                                </button>
                                <div
                                  data-creature-l2-loc={item.id}
                                  className="flex @[940px]:hidden items-center min-h-[18px] text-caption text-text-secondary"
                                >
                                  <span className="truncate">{locText}</span>
                                </div>
                              </div>
                            </div>

                            <div className="hidden @[940px]:block text-body text-text-secondary truncate">
                              {locText}
                            </div>

                            <div className="hidden @[940px]:block min-w-0 text-body text-text-secondary">
                              <CreatureWhen item={item} />
                            </div>

                            <div className="hidden @[940px]:block text-right text-body font-semibold text-text-primary tabular-nums whitespace-nowrap">
                              {item.price !== null ? t('handbook.coinsAmount', { price: item.price }) : '—'}
                            </div>

                            <div className="mt-auto pt-1.5 flex @[940px]:hidden items-center justify-between gap-2 text-caption leading-4 text-text-muted tabular-nums">
                              <span className="text-body font-semibold text-text-primary">
                                {item.price !== null ? t('handbook.coinsAmount', { price: item.price }) : '—'}
                              </span>
                              <CreatureWhen item={item} />
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  </div>
                ) : (
                  <div className="grid grid-cols-[repeat(auto-fill,minmax(270px,1fr))] gap-3 items-stretch" data-creature-grid="true">
                    {pageItems.map((item) => (
                      <CreatureCard
                        key={item.id}
                        item={item}
                        checked={isMarked(owned, item.id)}
                        onOpen={setId}
                        onToggle={(creatureId) => toggle(creatureId, handbookName(item.names, language))}
                      />
                    ))}
                  </div>
                )
              ) : (
                <div className="flex-1 min-h-[200px] flex items-center justify-center rounded-md border border-dashed border-border bg-bg-elevated text-sm text-text-secondary">
                  {t('handbook.noResults')}
                </div>
              )}

              {!inAlbum && maxPage > 0 && (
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
            </>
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
