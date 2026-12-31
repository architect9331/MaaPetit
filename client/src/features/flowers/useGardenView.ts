import { useCallback, useEffect, useMemo, useState } from 'react';
import { gardenHistogram } from './flowerGardenView';
import {
  evaluateGarden, CUSTOM_GARDEN_MAX_SIZE, flowerPlacementLayout, type FlowerPlantCell,
} from '@/catalog/flowerGarden';
import { trialRecipe, type FlowerColorId, type FlowerRecipe } from '@/catalog/flowerHybrid';
import type { SolveMultiRecipeParams, SolveMultiRecipeResult } from '@/catalog/flowerLayout';
import { canEditFlowerLayout, type FlowerPlan } from '@/records/flowerPlan';

interface GardenViewInput {
  open: boolean;
  plan: FlowerPlan;
  setPlan: (update: (now: FlowerPlan) => FlowerPlan) => void;
  solvedLayout: SolveMultiRecipeResult;
  displayedParams: SolveMultiRecipeParams;
  computing: boolean;
  activeRecipe: FlowerRecipe | undefined;
  targetColors: readonly FlowerColorId[];
}

/** 视图和诊断状态跟随工作台，切换页签后仍保留。 */
export function useGardenView({
  open, plan, setPlan, solvedLayout, displayedParams, computing, activeRecipe, targetColors,
}: GardenViewInput) {
  const { customTool, manualCells, brushColor, simFamily } = plan;
  const [gardenView, setGardenView] = useState<'flowers' | 'text' | 'heat'>('flowers');
  const [diagnose, setDiagnose] = useState(false);
  const [inspected, inspect] = useState<number | null>(null);
  const [isPainting, setIsPainting] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onMouseUp = () => setIsPainting(false);
    window.addEventListener('mouseup', onMouseUp);
    return () => window.removeEventListener('mouseup', onMouseUp);
  }, [open]);

  // 画布尺寸、障碍和花位取自同一次求解，避免调整地形时混用新旧网格。
  const placement = useMemo(() => flowerPlacementLayout(displayedParams.spaceMode, solvedLayout),
    [displayedParams.spaceMode, solvedLayout]);
  const {
    rows: displayRows, cols: displayCols, obstacles: displayObstacles, boundaryMode: displayBoundary,
  } = placement;
  const canEdit = canEditFlowerLayout(plan, displayedParams) && (!computing || customTool === 'obstacle');
  const isManualOverride = canEdit && manualCells !== null && manualCells.length === solvedLayout.cells.length;
  const displayCells = isManualOverride ? manualCells : placement.cells;
  const tooLargeToEdit = Math.max(displayRows, displayCols) > CUSTOM_GARDEN_MAX_SIZE;

  const evaluation = useMemo(
    () =>
      evaluateGarden(displayRows, displayCols, displayCells, {
        obstacles: displayObstacles,
        boundaryMode: displayBoundary,
        trialRoute: trialRecipe(activeRecipe?.id)?.id,
        targetFamily: activeRecipe?.family,
        targetColors,
      }),
    [displayRows, displayCols, displayCells, displayObstacles, displayBoundary, activeRecipe, targetColors],
  );

  const histogram = useMemo(
    () => gardenHistogram(displayCells, displayObstacles, evaluation.perCell),
    [displayCells, displayObstacles, evaluation],
  );
  useEffect(() => { inspect(null); }, [displayCols, displayRows, canEdit]);

  const applyCustomCellAction = useCallback((index: number, isRightClick = false) => {
    setPlan((prev) => {
      if (!canEdit || !canEditFlowerLayout(prev, displayedParams)) return prev;
      if (customTool === 'obstacle' || prev.customObstacles[index]) {
        if (prev.customObstacles[index] === !isRightClick) return prev;
        const obstacles = [...prev.customObstacles];
        obstacles[index] = !isRightClick;
        return { ...prev, customObstacles: obstacles, manualCells: customTool === 'obstacle' ? null : prev.manualCells };
      }

      const base = prev.manualCells ?? solvedLayout.cells;
      const nextVal: FlowerPlantCell | null =
        isRightClick || brushColor === null ? null : { family: simFamily, color: brushColor };
      const curr = base[index];
      if (
        (curr === null && nextVal === null) ||
        (curr !== null &&
          nextVal !== null &&
          curr.family === nextVal.family &&
          curr.color === nextVal.color)
      ) {
        return prev;
      }
      const copy = [...base];
      copy[index] = nextVal;
      return { ...prev, manualCells: copy };
    });
  }, [setPlan, canEdit, displayedParams, customTool, solvedLayout.cells, brushColor, simFamily]);

  // 纯进度消息不会改变画布。编辑权限或画笔改变时仍需更新格子的事件处理器。
  const showHalo = displayedParams.spaceMode === 'unbounded';
  return useMemo(() => ({
    displayRows, displayCols, displayCells, displayObstacles, displayBoundary, showHalo,
    canEdit, isManualOverride, tooLargeToEdit, evaluation, histogram,
    gardenView, setGardenView, diagnose, setDiagnose, inspected, inspect,
    isPainting, setIsPainting, applyCustomCellAction,
  }), [
    displayRows, displayCols, displayCells, displayObstacles, displayBoundary, showHalo,
    canEdit, isManualOverride, tooLargeToEdit, evaluation, histogram,
    gardenView, diagnose, inspected, isPainting, applyCustomCellAction,
  ]);
}

export type GardenView = ReturnType<typeof useGardenView>;
