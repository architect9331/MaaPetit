import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { Check, Plus } from 'lucide-react';
import { getRecipeName, type CuisineRecipe } from '@/catalog/cuisineRecipes';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import {
  AUTO_COOK_MAX_DISHES,
  explorable as canExplore,
  needsUnlock,
  plannable,
} from '@/records/cookingAutoCookPlan';
import { useAutoCookPlanStore, useExplorePlanStore } from '@/records/cookingAutoCookPlanStore';
import { hasCuisineAlbumData, ownedRecipeIds } from '@/records/cuisineOwnedRecipes';
import { getRecipeStatus, type RecipeStatusInfo } from '@/records/cuisineRecipeStatus';
import { useCuisineRecordStore } from '@/records/cuisineRecordStore';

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
  recipe: CuisineRecipe | null;
  info: RecipeStatusInfo | undefined;
  /** 图鉴收集了没有（自由烹饪专属的菜只看这个）；null 是不知道 */
  collected?: boolean | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const id = recipe?.id ?? '';
  const cookFull = useAutoCookPlanStore((state) => state.plan.entries.length >= AUTO_COOK_MAX_DISHES);
  const exploring = useExplorePlanStore((state) => state.plan.entries.some((entry) => entry.recipe === id));
  const exploreFull = useExplorePlanStore((state) => state.plan.entries.length >= AUTO_COOK_MAX_DISHES);
  if (!recipe) return null;
  const canAddExplore = !exploring && !exploreFull && canExplore(info, recipe, collected);
  const explore = () => useExplorePlanStore.getState().add(recipe.id, 0, 'unlock');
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
        useAutoCookPlanStore.getState().add(recipe.id);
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
 */
export function AutoCookToggleButton({
  recipe,
  info,
  collected = null,
}: {
  recipe: CuisineRecipe;
  info: RecipeStatusInfo | undefined;
  collected?: boolean | null;
}) {
  const { t } = useTranslation();
  const added = useAutoCookPlanStore((state) => state.plan.entries.some((entry) => entry.recipe === recipe.id));
  const full = useAutoCookPlanStore((state) => state.plan.entries.length >= AUTO_COOK_MAX_DISHES);
  const [asking, setAsking] = useState(false);
  const toggle = () => {
    if (added) useAutoCookPlanStore.getState().remove(recipe.id);
    else if (needsUnlock(info, recipe, collected)) setAsking(true);
    else useAutoCookPlanStore.getState().add(recipe.id);
  };
  return (
    <>
      <button
        type="button"
        onClick={toggle}
        // A dish not learned yet still opens the dialog when the list is full: it can go to Auto-Explore alone.
        disabled={!added && full && !needsUnlock(info)}
        aria-pressed={added}
        data-mp-tooltip={t(added ? 'cookingWorkbench.autoCookAddedTip' : full ? 'cookingWorkbench.autoCookFull' : 'cookingWorkbench.autoCookAddTip', { count: AUTO_COOK_MAX_DISHES })}
        className={planToggle(added)}
        data-autocook-toggle={recipe.id}
      >
        {added ? <Check className="h-3 w-3" /> : <Plus className="h-3 w-3" />}
        {t('cookingWorkbench.tabAutoCook')}
      </button>
      <ExploreFirstDialog recipe={asking ? recipe : null} info={info} collected={collected} onClose={() => setAsking(false)} />
    </>
  );
}

/**
 * 料理卡片、料理详情和友邻轻量食谱卡共用的「+自动做菜」：自动做菜做得了的菜才放（自由烹饪专属的菜也算）。
 * 没给 info 时按当前料理记录算（友邻那边没有工作台的状态表），记录还没读过就先读一次。
 */
export function PlanButton({ recipe, info }: { recipe: CuisineRecipe; info?: RecipeStatusInfo }) {
  const record = useCuisineRecordStore((state) => state.view?.record ?? null);
  const loaded = useCuisineRecordStore((state) => state.view !== null);
  useEffect(() => {
    if (!info && !loaded) void useCuisineRecordStore.getState().load();
  }, [info, loaded]);
  const owned = useMemo(() => ownedRecipeIds(record), [record]);
  // 自由烹饪专属菜只认图鉴收集：没同步过万象收藏时不知道（null）
  const collected = hasCuisineAlbumData(record, owned) ? owned.has(recipe.id) : null;
  const status = info ?? getRecipeStatus(recipe, record, owned.has(recipe.id));
  return plannable(recipe) ? <AutoCookToggleButton recipe={recipe} info={status} collected={collected} /> : null;
}
