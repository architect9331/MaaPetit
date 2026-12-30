import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FlowerPlantCell, GardenSnapshot } from '@/catalog/flowerGarden';
import {
  canToggleMultiRecipe, getFamilyColorTiers, trialRecipe, type FlowerColorId, type FlowerRecipe,
} from '@/catalog/flowerHybrid';
import { useFlowerInventory } from '@/records/flowerInventory/store';
import {
  changedSettings, customFlowerPlan, defaultFlowerTrial, flowerPlanTrial, getInventoryLayoutInputs, getLayoutInputs,
  getRecipeSelection, getTargetPriority, newFlowerTrial, planFromGarden, resizeGarden, switchFlowerFamily, syncParentDraft,
  trialOn, type FlowerPlan,
} from '@/records/flowerPlan';
import { useFlowerPlanStore } from '@/records/flowerPlan/store';

/**
 * 一次排阵。选了什么由 `records/flowerPlan` 存着，别的窗口改了这里也跟着变；试算和手绘只在这里，切换页签时保留，隐藏工作台才重置。
 */
export function useFlowerPlan(open: boolean, showSimulator: boolean) {
  const settings = useFlowerPlanStore(state => state.settings);
  const maxFlowerCount = useFlowerPlanStore(state => state.maxFlowerCount);
  const available = useFlowerInventory(state => state.available);
  const [made, setMade] = useState(() => ({ trial: newFlowerTrial(settings), madeFor: settings }));
  const latest = useRef(made);
  const plan = useMemo<FlowerPlan>(
    () => ({ ...settings, ...trialOn(settings, made.trial, made.madeFor) }), [settings, made],
  );
  // 接连几次改动之间页面不一定重画过，所以都从最新的那份改起。只有改了的几项设置才去存。
  const setPlan = useCallback((update: (now: FlowerPlan) => FlowerPlan) => {
    const store = useFlowerPlanStore.getState();
    const now = { ...store.settings, ...trialOn(store.settings, latest.current.trial, latest.current.madeFor) };
    const next = update(now);
    if (next === now) return;
    const changed = changedSettings(now, next);
    if (Object.keys(changed).length) store.change(changed);
    latest.current = { trial: flowerPlanTrial(next), madeFor: next };
    setMade(latest.current);
  }, []);
  const updatePlan = useCallback((changes: Partial<FlowerPlan>) => {
    setPlan(now => ({ ...now, ...changes }));
  }, [setPlan]);
  const reSolve = useCallback((changes: Partial<FlowerPlan> = {}) => {
    updatePlan({ ...changes, manualCells: null });
  }, [updatePlan]);

  const {
    simFamily, trialRoute, activeTargets, priorityMode, customOrder, colorCounts,
    spaceMode, customRows, customCols, customObstacles, boundaryMode,
    quantityMode, totalCount, strictNoByproduct, breedingModel, objective, baseRatePct, guestWaterCount, npcWaterCount,
  } = plan;
  const simTiers = useMemo(() => getFamilyColorTiers(simFamily), [simFamily]);
  const selection = useMemo(
    () => getRecipeSelection(simFamily, trialRoute, activeTargets),
    [simFamily, trialRoute, activeTargets],
  );
  const { activeRecipe, activeRecipes, targetColors } = selection;
  useEffect(() => {
    if (!open) updatePlan(defaultFlowerTrial(activeRecipe?.parentA ?? null));
  }, [open, activeRecipe, updatePlan]);

  const followed = useRef(available);
  /** 手头的花变了：变的是亲本时，它在试算里填的数不再算数，重新排阵 */
  const followStock = useCallback((keepLayout = false) => {
    const before = followed.current;
    followed.current = useFlowerInventory.getState().available;
    setPlan((now) => {
      const { parentColors } = getRecipeSelection(now.simFamily, now.trialRoute, now.activeTargets);
      const { affectsPlan, remaining } = syncParentDraft(now.simFamily, parentColors, now.colorCounts, before, followed.current);
      if (!affectsPlan) return remaining === now.colorCounts ? now : { ...now, colorCounts: remaining };
      return { ...now, quantityMode: 'fixed_pair', colorCounts: remaining, manualCells: keepLayout ? now.manualCells : null };
    });
  }, [setPlan]);
  // 别处改的（扫描，别的窗口）：手绘的阵留着
  useEffect(() => followStock(true), [available, followStock]);
  /** 试算里改过的数刚刚成了手头的数：阵型不用重排，只清除数量草稿 */
  const trialKept = useCallback(() => {
    followed.current = useFlowerInventory.getState().available;
    updatePlan({ colorCounts: {} });
  }, [updatePlan]);

  const priority = useMemo(
    () => getTargetPriority(simFamily, targetColors, priorityMode, customOrder),
    [simFamily, targetColors, priorityMode, customOrder],
  );
  const inputs = useMemo(
    () => getInventoryLayoutInputs(activeRecipes, available, colorCounts, maxFlowerCount),
    [activeRecipes, available, colorCounts, maxFlowerCount],
  );
  const showingSimulator = open && showSimulator;
  const layout = useMemo(() => getLayoutInputs({
    simFamily, spaceMode, customRows, customCols, customObstacles, boundaryMode,
    quantityMode, totalCount, strictNoByproduct, breedingModel, objective, baseRatePct, guestWaterCount, npcWaterCount,
  }, selection, inputs, priority.ranks, maxFlowerCount, showingSimulator), [
    simFamily, spaceMode, customRows, customCols, customObstacles, boundaryMode,
    quantityMode, totalCount, strictNoByproduct, breedingModel, objective, baseRatePct, guestWaterCount, npcWaterCount,
    selection, inputs, priority, maxFlowerCount, showingSimulator,
  ]);

  const chooseRecipe = useCallback((recipe: FlowerRecipe, resetQuantity = false) => {
    setPlan(now => ({
      ...switchFlowerFamily(now, recipe.family),
      activeTargets: [recipe.result],
      trialRoute: trialRecipe(recipe.id)?.id,
      brushColor: recipe.parentA,
      manualCells: null,
      ...(resetQuantity && { quantityMode: 'fixed_pair', colorCounts: {} }),
    }));
  }, [setPlan]);

  /** 正在输入框里打的上限；没在打时照存着的显示 */
  const [maxCountDraft, setMaxCountDraft] = useState<string | null>(null);

  // 右栏只依赖方案和库存投影。进度消息不会改变这些值或对应的编辑动作。
  const controls = useMemo(() => ({
    plan, simTiers, ...selection, priority, inputs, ...layout,
    maxFlowerCount, setMaxFlowerCount: useFlowerPlanStore.getState().setMaxFlowerCount,
    maxCountDraft: maxCountDraft ?? String(maxFlowerCount), setMaxCountDraft,
    updatePlan, reSolve, chooseRecipe,
    setParentColorCount(color: FlowerColorId, next: number) {
      reSolve({ colorCounts: { ...plan.colorCounts, [color]: next } });
    },
    commitMaxFlowerCount(raw: string) {
      const typed = Number.parseInt(raw, 10);
      if (Number.isFinite(typed)) useFlowerPlanStore.getState().setMaxFlowerCount(typed);
      setMaxCountDraft(null);
      const next = useFlowerPlanStore.getState().maxFlowerCount;
      updatePlan({ totalCount: Math.max(layout.minTotalForAutoSplit, Math.min(next, plan.totalCount)) });
    },
    moveTarget(index: number, offset: number) {
      const order = [...priority.ordered];
      const other = index + offset;
      [order[index], order[other]] = [order[other], order[index]];
      updatePlan({ customOrder: order });
    },
    selectFamily(family: FlowerPlan['simFamily']) {
      setPlan(now => switchFlowerFamily(now, family));
    },
    handleToggleMultiRecipe(recipe: FlowerRecipe) {
      if (recipe.family !== plan.simFamily || !canToggleMultiRecipe(selection.activeRecipes, recipe)) {
        chooseRecipe(recipe);
        return;
      }
      const targets = selection.targetColors;
      const nextTargets = targets.includes(recipe.result)
        ? targets.filter(color => color !== recipe.result)
        : [...targets, recipe.result];
      reSolve({ activeTargets: nextTargets });
    },
  }), [
    plan, simTiers, selection, priority, inputs, layout, maxFlowerCount, maxCountDraft,
    updatePlan, reSolve, chooseRecipe, setPlan,
  ]);

  const handleResizeCustomGarden = (rows: number, cols: number) => setPlan(now => resizeGarden(now, rows, cols));
  const handleEnterCustomFromSolved = (rows: number, cols: number, cells: readonly (FlowerPlantCell | null)[]) => {
    const custom = customFlowerPlan(rows, cols, cells);
    if (custom) updatePlan(custom);
  };
  /** 摆成存过的一块花田；摆不成时什么也不改 */
  const restoreGarden = useCallback((garden: GardenSnapshot) => {
    let restored = false;
    setPlan((now) => {
      const next = planFromGarden(now, garden);
      restored = next !== null;
      return next ?? now;
    });
    return restored;
  }, [setPlan]);

  return {
    plan, setPlan, updatePlan, reSolve, chooseRecipe, controls, followStock, trialKept,
    inputs, activeRecipe, targetColors, trial: selection.trial, requiredParents: selection.requiredParents,
    insufficient: layout.insufficient, solveParams: layout.solveParams,
    handleResizeCustomGarden, handleEnterCustomFromSolved, restoreGarden,
  };
}

export type FlowerPlanModel = ReturnType<typeof useFlowerPlan>;
