import { useEffect, useId, useRef, useState } from 'react';
import type { PlanTarget } from '@/records/isletFilters';
import { creatureById } from '@/catalog/handbookCreatures';
import { isletById, isletsForCreature, regions, starMaps, type Islet } from '@/catalog/handbookStarsea';

export type StarView = 'map' | 'grid' | 'list';

interface StarseaTarget {
  open: boolean;
  isPage: boolean;
  initialIsletId?: string | null;
  initialHighlightCreatureId?: string | null;
  jumpSeq?: number;
}

export function useStarseaNavigation({
  open, isPage, initialIsletId, initialHighlightCreatureId, jumpSeq,
}: StarseaTarget) {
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
  const [targets, setTargets] = useState<ReadonlySet<PlanTarget>>(new Set());
  const [missingOnly, setMissingOnly] = useState(true);
  const detailSectionId = useId();
  const lastAppliedJumpSeqRef = useRef<number>(0);
  const initializedModalRef = useRef(false);

  // Sync second/subsequent deep-link targets when Starsea workbench is already mounted
  useEffect(() => {
    if (!open) return;
    if (isPage && jumpSeq !== undefined) {
      if (jumpSeq === 0 || jumpSeq === lastAppliedJumpSeqRef.current) return;
      lastAppliedJumpSeqRef.current = jumpSeq;
    } else if (!isPage) {
      if (initializedModalRef.current) return;
      initializedModalRef.current = true;
    }
    if (initialIsletId || initialHighlightCreatureId) setTargets(new Set());
    if (initialIsletId) {
      const target = isletById.get(initialIsletId);
      if (target) {
        setQuery('');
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
    // 每次外部定位都使用本次的生物参数，普通选岛则保留手动高亮。
    setHighlight(initialHighlightCreatureId ?? null);
    if (initialHighlightCreatureId) {
      setQuery('');
      setView('map');
    }
  }, [open, isPage, jumpSeq, initialIsletId, initialHighlightCreatureId]);

  // Escape closes non-blocking right drawer in page mode (ignored if a higher blocking modal is active)
  useEffect(() => {
    if (!open || !isPage || !selected) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== 'Escape') return;
      if (document.querySelector('[data-mp-blocking-modal="true"]')) return;
      setSelected(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, isPage, selected]);

  const map = starMaps[region];
  const effectiveView = !map && view === 'map' ? 'grid' : view;
  const islet = selected ? isletById.get(selected) : undefined;
  const highlightCreature = highlight ? creatureById.get(highlight) : undefined;
  const highlighted = new Set(
    highlightCreature ? isletsForCreature(highlightCreature.id).map((item) => item.id) : [],
  );
  const changeRegion = (id: string) => {
    setRegion(id);
    setSelected(null);
    setQuery('');
  };
  const openPlanDetails = (item: Islet) => {
    setRegion(item.region ?? 'encounter');
    setSelected(item.id);
  };
  const selectIslet = (item: Islet) => {
    setTargets(new Set());
    openPlanDetails(item);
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

  return {
    targets, setTargets, missingOnly, setMissingOnly, selected, setSelected, setHighlight, region, setView, query, setQuery,
    detailSectionId, map, effectiveView, islet, highlightCreature,
    highlighted, openPlanDetails, changeRegion, selectIslet, showHighlight,
  };
}
