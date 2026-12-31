import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { Check, Plus } from 'lucide-react';
import { getRecipeName, type Recipe } from '@/catalog/recipes';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { AUTO_COOK_MAX_DISHES, hasPortions } from '@/records/cookingPlan';
import { explorable as canExplore, isUnlearned, plannable } from '@/records/cookingPlan';
import { useAutoCookPlanStore, useExplorePlanStore } from '@/records/cookingPlan/store';
import { wholeRecipeMarks } from '@/records/cooking';
import { getRecipeStatus, type RecipeStatusInfo } from '@/records/recipeStatus';
import { useCookingRecordStore } from '@/records/cooking/store';

/**
 * 料理记录说还没学会的菜要加进自动做菜时的弹窗：自动做菜会跳过它，可以只加入自动探索，
 * 或者两边都加（探索完学会了，下次自动做菜就会做）。
 */
export function ExploreFirstDialog({
  recipe,
  info,
  collected = null,
  onClose,
}: {
  /** 要问的菜；null 时不显示 */
  recipe: Recipe | null;
  info: RecipeStatusInfo | undefined;
  /** 图鉴收集了没有（自由烹饪专属的菜只看这个）；null 是不知道 */
  collected?: boolean | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const id = recipe?.id ?? '';
  const cookFull = useAutoCookPlanStore((state) => state.plan.entries.length >= AUTO_COOK_MAX_DISHES);
  const exploring = useExplorePlanStore((state) => hasPortions(state.plan.entries, id));
  const exploreFull = useExplorePlanStore((state) => state.plan.entries.length >= AUTO_COOK_MAX_DISHES);
  if (!recipe) return null;
  const canAddExplore = !exploring && !exploreFull && canExplore(info, recipe, collected);
  const explore = () => useExplorePlanStore.getState().atLeast([{ recipe: recipe.id }]);
  const message = [
    t('cookingWorkbench.exploreFirstBody'),
    exploring ? t('cookingWorkbench.exploreFirstInList') : exploreFull ? t('cookingWorkbench.exploreFirstFull') : '',
  ].filter(Boolean).join(' ');
  return (
    <ConfirmDialog
      open
      title={t('cookingWorkbench.exploreFirstTitle', { name: getRecipeName(recipe) })}
      message={message}
      cancelText={t('common.cancel')}
      secondaryConfirmText={canAddExplore ? t('cookingWorkbench.exploreFirstExplore') : undefined}
      onSecondaryConfirm={canAddExplore ? () => { explore(); onClose(); } : undefined}
      confirmText={t(canAddExplore ? 'cookingWorkbench.exploreFirstBoth' : 'cookingWorkbench.exploreFirstCook')}
      confirmDisabled={cookFull}
      onConfirm={() => {
        if (canAddExplore) explore();
        useAutoCookPlanStore.getState().atLeast([{ recipe: recipe.id }]);
        onClose();
      }}
      onCancel={onClose}
      layerClassName="z-[170]"
    />
  );
}

const planToggle = (added: boolean) =>
  clsx(
    'relative z-10 inline-flex h-[20px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-xs px-1.5 text-caption font-medium text-accent disabled:opacity-40',
    added ? 'bg-accent/15' : 'hover:bg-accent/10',
  );

/**
 * 菜谱卡片右下角的「+自动做菜」：已在清单里时显示「✓ 自动做菜」，再点一下移出。份数等在「自动做菜」页签里调。
 * 料理记录说还没学会的菜（自由烹饪专属的菜是图鉴里没收集）先弹窗问（见 ExploreFirstDialog）。
 * 给了 portions 时要这么多份：清单里不到的不算加好，点一下补足。
 */
export function AutoCookToggleButton({
  recipe,
  info,
  collected = null,
  look = planToggle,
  portions,
}: {
  recipe: Recipe;
  info: RecipeStatusInfo | undefined;
  collected?: boolean | null;
  look?: (added: boolean) => string;
  portions?: number;
}) {
  const { t } = useTranslation();
  const listed = useAutoCookPlanStore((state) => hasPortions(state.plan.entries, recipe.id));
  const added = useAutoCookPlanStore((state) => hasPortions(state.plan.entries, recipe.id, portions));
  const full = useAutoCookPlanStore((state) => state.plan.entries.length >= AUTO_COOK_MAX_DISHES) && !listed;
  const [asking, setAsking] = useState(false);
  const toggle = () => {
    const { atLeast, remove } = useAutoCookPlanStore.getState();
    if (added) remove(recipe.id);
    else if (!listed && isUnlearned(info, recipe, collected)) setAsking(true);
    else atLeast([{ recipe: recipe.id, portions }]);
  };
  return (
    <>
      <button
        type="button"
        onClick={toggle}
        // A dish not learned yet still opens the dialog when the list is full: it can go to Auto-Explore alone.
        disabled={!added && full && !isUnlearned(info)}
        aria-pressed={added}
        data-mp-tooltip={t(added ? 'cookingWorkbench.autoCookAddedTip' : full ? 'cookingWorkbench.autoCookFull' : 'cookingWorkbench.autoCookAddTip', { count: AUTO_COOK_MAX_DISHES })}
        className={look(added)}
        data-autocook-toggle={recipe.id}
      >
        {added ? <Check className="h-3 w-3" /> : <Plus className="h-3 w-3" />}
        {t('cookingWorkbench.tabAutoCook')}{portions !== undefined && portions > 1 && ` ×${portions}`}
      </button>
      <ExploreFirstDialog recipe={asking ? recipe : null} info={info} collected={collected} onClose={() => setAsking(false)} />
    </>
  );
}

/**
 * 料理卡片、料理详情和友邻轻量食谱卡共用的「+自动做菜」：自动做菜做得了的菜才放（自由烹饪专属的菜也算）。
 * 没给 info 时按当前料理记录算（友邻那边没有工作台的状态表），记录还没读过就先读一次。和别的按钮排在一起时用 look 换样子。
 */
export function PlanButton({ recipe, info, look, portions }: { recipe: Recipe; info?: RecipeStatusInfo; look?: (added: boolean) => string; portions?: number }) {
  const record = useCookingRecordStore((state) => state.record);
  const loaded = record !== null;
  useEffect(() => {
    if (!info && !loaded) void useCookingRecordStore.getState().load();
  }, [info, loaded]);
  const marks = useMemo(() => wholeRecipeMarks(record), [record]);
  // 自由烹饪专属菜只认图鉴收集：没同步过万象收藏时不知道（null）
  const collected = marks?.has(recipe.id) ?? null;
  const status = info ?? getRecipeStatus(recipe, record, collected ?? false);
  return plannable(recipe) ? <AutoCookToggleButton recipe={recipe} info={status} collected={collected} look={look} portions={portions} /> : null;
}
