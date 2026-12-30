import { useEffect, useMemo, useState } from 'react';
import { useCreatureConditionControls } from '@/hooks/useCreatureConditionControls';
import { BROWSE_EXCLUDE_DIMENSIONS } from '@/utils/creatureConditionFilters';
import { handbookName } from '@/utils/handbook';
import {
  creatureAreaFilters, creatureAreas, creatureById, creatureInArea, creatures,
  createDefaultCreatureFilters, filterCreatures, getHabitatsForKind, isCreatureAvailableInSeason,
  type CreatureFilters,
} from '@/utils/handbookCreatures';
import { creatureGiftReactions } from '@/utils/handbookNeighborGifts';
import { neighbors } from '@/utils/handbookNeighbors';
import { countGifts, EMPTY_NEIGHBOR_GIFT_FILTER, matchesGiftFilter, type NeighborGiftFilter } from '@/utils/neighborGifts';
import { getIsletCreatureIds, isletById, islets } from '@/utils/handbookStarsea';
import { summarizeCreaturePool } from '@/utils/creaturePlanner';
import { useCreatureClock } from './useCreatureClock';

const PAGE_SIZE = 36;

export function areaForCreature(id?: string | null) {
  const target = id ? creatureById.get(id) : undefined;
  return target && creatureAreas.find((area) => creatureInArea(target, area));
}

export function useCreatureBrowser(
  open: boolean, language: string, owned: ReadonlySet<string>, inAlbum: boolean, initialCreatureId?: string | null,
) {
  const { currentSeason, liveTime } = useCreatureClock(open);
  const [page, setPage] = useState(0);
  const [selectedIsletId, setSelectedIsletId] = useState<string>('any');
  const [neighborGift, setNeighborGift] = useState(EMPTY_NEIGHBOR_GIFT_FILTER);
  const [selectedFilters, setFilters] = useState<CreatureFilters>(() => {
    return createDefaultCreatureFilters(areaForCreature(initialCreatureId) ?? 'all');
  });
  const followTime = selectedFilters.time === 'current';
  // Counts, the catalog and the planner all need a concrete time, including after a day/night change.
  const filters = useMemo(
    () => followTime ? { ...selectedFilters, time: liveTime } : selectedFilters,
    [selectedFilters, followTime, liveTime],
  );

  // 仅在筛选范围实际变化时回到首页。没有跟随当前时段时，不因日夜交替而翻页。
  useEffect(() => setPage(0), [currentSeason, filters.time, filters.area]);

  const habitatOptions = useMemo(() => getHabitatsForKind(filters.kind), [filters.kind]);
  const isletAllowedIds = useMemo(() => {
    if (filters.area !== 'starsea' || selectedIsletId === 'any') return undefined;
    const islet = isletById.get(selectedIsletId);
    return islet ? new Set(getIsletCreatureIds(islet)) : undefined;
  }, [filters.area, selectedIsletId]);

  const giftCounts = useMemo(
    () => countGifts(creatures, neighbors.map((neighbor) => neighbor.id), creatureGiftReactions),
    [],
  );
  // 当季可遇和友邻喜好只筛图鉴。刷取规划仍按原有情景条件计算。
  const browseIds = useMemo(
    () => new Set(
      creatures
        .filter((item) =>
          isCreatureAvailableInSeason(item, currentSeason) &&
          matchesGiftFilter(neighborGift, (neighborId) => creatureGiftReactions(item, neighborId)),
        )
        .map((item) => item.id),
    ),
    [currentSeason, neighborGift],
  );
  const allowedIds = useMemo(
    () => isletAllowedIds
      ? new Set([...isletAllowedIds].filter((entry) => browseIds.has(entry)))
      : browseIds,
    [isletAllowedIds, browseIds],
  );

  const sortedIslets = useMemo(
    () =>
      [...islets].sort((a, b) =>
        handbookName(a.names, language).localeCompare(handbookName(b.names, language), language),
      ),
    [language],
  );

  const visible = useMemo(
    () => filterCreatures(filters, owned, allowedIds),
    [filters, owned, allowedIds],
  );
  const poolSummary = useMemo(() => summarizeCreaturePool(visible, owned), [visible, owned]);

  const counts = useMemo(
    () =>
      creatureAreaFilters.map((area) => ({
        area,
        count: filterCreatures(
          {
            ...filters,
            area,
            starseaScope: area === 'starsea' ? filters.starseaScope : 'any',
          },
          owned,
          area === 'starsea' ? allowedIds : browseIds,
        ).length,
      })),
    [filters, owned, allowedIds, browseIds],
  );

  const excludeControls = useCreatureConditionControls({
    state: selectedFilters,
    setState: setFilters,
    dimensions: BROWSE_EXCLUDE_DIMENSIONS,
    onMutate: () => setPage(0),
  });

  const hasNonDefaultFilters =
    filters.area !== 'all' ||
    filters.kind !== 'all' ||
    filters.query.trim().length > 0 ||
    filters.progress !== 'all' ||
    filters.time !== 'any' ||
    filters.weather !== 'any' ||
    excludeControls.exclusionCount > 0 ||
    filters.rank !== 'any' ||
    (filters.habitat ?? 'any') !== 'any' ||
    (filters.starseaScope ?? 'any') !== 'any' ||
    selectedIsletId !== 'any' ||
    neighborGift.neighbor !== null ||
    (filters.matchMode ?? 'pool') !== 'pool' ||
    (!inAlbum && (filters.sortBy ?? 'default') !== 'default');

  const maxPage = Math.max(0, Math.ceil(visible.length / PAGE_SIZE) - 1);
  const shownPage = Math.min(page, maxPage);
  const pageItems = visible.slice(shownPage * PAGE_SIZE, (shownPage + 1) * PAGE_SIZE);

  function change<K extends keyof CreatureFilters>(key: K, value: CreatureFilters[K]) {
    if (key === 'time' || key === 'weather') {
      excludeControls.selectCondition(key, value as string);
      return;
    }
    setFilters((previous) => {
      const next: CreatureFilters = { ...previous, [key]: value };
      if (key === 'kind') {
        const allowedHabitats = getHabitatsForKind(value as CreatureFilters['kind']);
        if (next.habitat && next.habitat !== 'any' && !allowedHabitats.includes(next.habitat)) {
          next.habitat = 'any';
        }
      }
      if (key === 'area' && value !== 'starsea') {
        next.starseaScope = 'any';
      }
      return next;
    });
    if ((key === 'area' && value !== 'starsea') || (key === 'starseaScope' && value !== 'any')) {
      setSelectedIsletId('any');
    }
    setPage(0);
  }

  function resetAllFilters() {
    setFilters(createDefaultCreatureFilters('all'));
    setSelectedIsletId('any');
    setNeighborGift(EMPTY_NEIGHBOR_GIFT_FILTER);
    setPage(0);
  }

  function selectIslet(id: string) {
    setSelectedIsletId(id);
    if (id !== 'any') setFilters((previous) => ({ ...previous, starseaScope: 'any' }));
    setPage(0);
  }

  function selectGift(gift: NeighborGiftFilter) {
    setNeighborGift(gift);
    setPage(0);
  }

  return {
    filters, change, resetAllFilters, hasNonDefaultFilters, excludeControls, currentSeason, liveTime, followTime,
    habitatOptions, sortedIslets, selectedIsletId, selectIslet, neighborGift, giftCounts, selectGift,
    visible, poolSummary, counts, pageItems, maxPage, shownPage, setPage,
  };
}
