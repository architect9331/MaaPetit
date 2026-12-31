import { useMemo, useState } from 'react';
import { creatureById, type CreatureAreaFilter } from '@/catalog/handbookCreatures';
import type { Marked } from '@/records/marks';
import { buildPlanFromFilters, type CreatureFilters, type FarmingPlan } from '@/records/creaturePlan';

const MAX_COMPARE_PLANS = 3;

export function useCreaturePlans(filters: CreatureFilters, selectedIsletId: string, owned: Marked) {
  const [plannerArea, setPlannerArea] = useState<CreatureAreaFilter>('all');
  const [targetIds, setTargetIds] = useState<string[]>([]);
  const [pinnedPlans, setPinnedPlans] = useState<FarmingPlan[]>([]);

  const currentScenarioPlan = useMemo(
    () =>
      buildPlanFromFilters(filters, owned, {
        isletId: filters.area === 'starsea' && selectedIsletId !== 'any' ? selectedIsletId : undefined,
        targetIds,
      }),
    [filters, owned, selectedIsletId, targetIds],
  );
  const currentScenarioPinned = useMemo(
    () => pinnedPlans.some((plan) => plan.id === currentScenarioPlan.id),
    [pinnedPlans, currentScenarioPlan.id],
  );

  function toggleTarget(creatureId: string) {
    setTargetIds((previous) =>
      previous.includes(creatureId)
        ? previous.filter((entry) => entry !== creatureId)
        : [...previous, creatureId],
    );
  }

  function addTargets(ids: readonly string[]) {
    if (ids.length === 0) return;
    setTargetIds((previous) => {
      const existing = new Set(previous);
      const next = [...previous];
      for (const id of ids) {
        if (existing.has(id) || !creatureById.has(id)) continue;
        existing.add(id);
        next.push(id);
      }
      return next.length === previous.length ? previous : next;
    });
  }

  function removeTargets(ids: readonly string[]) {
    if (ids.length === 0) return;
    setTargetIds((previous) => {
      const removing = new Set(ids);
      const next = previous.filter((entry) => !removing.has(entry));
      return next.length === previous.length ? previous : next;
    });
  }

  function togglePinPlan(plan: FarmingPlan) {
    setPinnedPlans((previous) => {
      if (previous.some((entry) => entry.id === plan.id)) {
        return previous.filter((entry) => entry.id !== plan.id);
      }
      if (previous.length >= MAX_COMPARE_PLANS) return previous;
      return [...previous, plan];
    });
  }

  const plannerBadgeCount = targetIds.length + pinnedPlans.length;
  const atLimit = !currentScenarioPinned && pinnedPlans.length >= MAX_COMPARE_PLANS;
  return {
    plannerArea, setPlannerArea, targetIds, pinnedPlans, plannerBadgeCount,
    toggleTarget, addTargets, removeTargets, togglePinPlan,
    clearTargets: () => setTargetIds([]),
    clearPinnedPlans: () => setPinnedPlans([]),
    currentScenarioPinned, atLimit, toggleScenario: () => togglePinPlan(currentScenarioPlan),
  };
}
