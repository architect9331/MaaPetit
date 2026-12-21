import { type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import type { TFunction } from 'i18next';
import { GAME_ICONS } from '@/assets/gameIcons';
import { HandbookItemIcon } from './handbook/HandbookItemIcon';
import {
  getApplianceLabel,
  getCategoryLabel,
  getQualityLabel,
  getRecipeBuffLabel,
  getRecipeName,
  getRecipeTagLabel,
  getSlotLabel,
  type CookingApplianceId,
  type CuisineRecipe,
  type IngredientSlot,
} from '@/utils/cuisineRecipes';
import { cookingDetails } from '@/utils/handbookCooking';
import { handbookName } from '@/utils/handbook';
import { neighbors } from '@/utils/handbookNeighbors';

const APPLIANCE_ICON_MAP: Partial<Record<CookingApplianceId, string>> = {
  pot: GAME_ICONS.appliancePot,
  oven: GAME_ICONS.applianceOven,
  juicer: GAME_ICONS.applianceJuicer,
};

const SPECIAL_NPC_NAMES: Readonly<Record<'zh-TW' | 'en' | 'ja' | 'ko' | 'vi', Readonly<Record<string, string>>>> = {
  'zh-TW': {
    纳蕾娜: '納蕾娜',
    莫白: '莫白',
    格连: '格連',
    艾莎莎尼: '艾莎莎尼',
  },
  en: {
    纳蕾娜: 'Nerina',
    莫白: 'Mobai',
    格连: 'Glenn',
    艾莎莎尼: 'Elsasani',
  },
  ja: {
    纳蕾娜: 'ネレイナ',
    莫白: 'モーバ',
    格连: 'グレン',
    艾莎莎尼: 'エササーニ',
  },
  ko: {
    纳蕾娜: '네리나',
    莫白: '모바이',
    格连: '글렌',
    艾莎莎尼: '엘샤샤니',
  },
  vi: {
    纳蕾娜: 'Nerina',
    莫白: 'Mobai',
    格连: 'Glenn',
    艾莎莎尼: 'Elsasani',
  },
};

function isTraditionalZhLocale(language: string): boolean {
  const lower = language.toLowerCase();
  return lower.startsWith('zh-tw') || lower.startsWith('zh-hk') || lower.startsWith('zh-hant');
}

function localizeNpcName(zhName: string, language: string): string {
  const neighbor = neighbors.find((n) => n.names['zh-CN'] === zhName);
  if (neighbor) return handbookName(neighbor.names, language);
  const lower = language.toLowerCase();
  if (isTraditionalZhLocale(language)) return SPECIAL_NPC_NAMES['zh-TW'][zhName] ?? zhName;
  if (lower.startsWith('zh')) return zhName;
  if (lower.startsWith('ja')) return SPECIAL_NPC_NAMES.ja[zhName] ?? zhName;
  if (lower.startsWith('ko')) return SPECIAL_NPC_NAMES.ko[zhName] ?? zhName;
  if (lower.startsWith('vi')) return SPECIAL_NPC_NAMES.vi[zhName] ?? zhName;
  return SPECIAL_NPC_NAMES.en[zhName] ?? zhName;
}

/**
 * 料理来源短标签（覆盖全库 150/165 道料理）：
 * 119 等级菜 Lv.N · 14 友邻秘制 友邻名（含 潮汐优格→纳蕾娜 兜底）· 8 奇迹 Lv.4+ ·
 * 3 生日 XX生日 · 5 任务 任务获得 · 1 节日 星礼节；自由烹饪/神秘/无记录秘制返回 null。
 */
export function getRecipeSourceShortTag(
  recipe: CuisineRecipe,
  language: string,
  t: TFunction,
): string | null {
  const detail = cookingDetails[recipe.name];
  if (detail?.unlockKind === 'level' && detail.level != null) {
    return `Lv.${detail.level}`;
  }
  if (recipe.category === 'miracle') {
    return 'Lv.4+';
  }
  if (detail?.unlockSource) {
    return localizeNpcName(detail.unlockSource, language);
  }
  const note = recipe.note.trim();
  if (!note) return null;

  const neighborMatch = /^通过(.+?)获得食谱/.exec(note);
  if (neighborMatch) {
    return localizeNpcName(neighborMatch[1], language);
  }
  const birthdayMatch = /^(.+?)生日赠礼获得$/.exec(note);
  if (birthdayMatch) {
    return t('cookingWorkbench.sourceBirthday', {
      name: localizeNpcName(birthdayMatch[1], language),
    });
  }
  if (note.includes('星礼节')) {
    return t('cookingWorkbench.sourceStarGiftDay');
  }
  if (note.startsWith('任务')) {
    return t('cookingWorkbench.sourceQuest');
  }
  return null;
}

export function getZeroSlotHint(recipe: CuisineRecipe, t: TFunction): string {
  if (recipe.category === 'miracle' && recipe.tags.length > 0) {
    return t('cookingWorkbench.miracleEmptyHint', {
      tag: getRecipeTagLabel(recipe.tags[0]),
    });
  }
  if (recipe.category === 'mysterious') {
    return t('cookingWorkbench.mysteriousEmptyHint');
  }
  return t('cookingWorkbench.noFixedIngredients');
}

function CookingApplianceCell({
  appliance,
  size = 'card',
}: {
  appliance: CookingApplianceId;
  size?: 'card' | 'list';
}) {
  const { t } = useTranslation();
  const iconSrc = APPLIANCE_ICON_MAP[appliance];
  const label =
    appliance === 'any'
      ? t('cookingWorkbench.applianceAnyCard')
      : getApplianceLabel(appliance);

  const iconClass =
    size === 'card'
      ? appliance === 'oven'
        ? 'w-[28px] h-[28px] -mx-[2px] -translate-y-[1px]'
        : appliance === 'pot'
          ? 'w-[26px] h-[26px] -ml-[1px]'
          : 'w-[23px] h-[23px] -mx-[3px] translate-y-[0.5px]'
      : appliance === 'oven'
        ? 'w-[27px] h-[27px] -mx-[2px] -translate-y-[1px]'
        : appliance === 'pot'
          ? 'w-[25px] h-[25px] -ml-[1px]'
          : 'w-[22px] h-[22px] -mx-[3px] translate-y-[0.5px]';

  return (
    <span
      className={clsx(
        'inline-flex items-center justify-start gap-1 min-h-[24px] max-w-full text-body leading-4 [overflow-wrap:anywhere]',
        iconSrc ? 'font-semibold text-text-secondary' : 'font-medium text-text-muted',
      )}
    >
      {iconSrc && (
        <img
          src={iconSrc}
          alt=""
          aria-hidden="true"
          className={clsx('object-contain block shrink-0', iconClass)}
        />
      )}
      <span>{label}</span>
    </span>
  );
}

function StaticIngredientChips({
  recipe,
  onOpen,
}: {
  recipe: CuisineRecipe;
  onOpen: () => void;
}) {
  const { t } = useTranslation();
  if (recipe.ingredients.length === 0) {
    return (
      <span className="inline-flex items-center min-h-[24px] text-caption text-text-muted">
        {getZeroSlotHint(recipe, t)}
      </span>
    );
  }
  return (
    <>
      {recipe.ingredients.map((slot: IngredientSlot, idx: number) => {
        const slotText = getSlotLabel(slot);
        const isRare = slot.quality !== 'normal';
        const title = isRare
          ? t('cookingWorkbench.slotQualityTitle', {
              slot: slotText,
              quality: getQualityLabel(slot.quality),
            })
          : undefined;
        return (
          <span
            key={`${recipe.id}-slot-${idx}`}
            data-mp-tooltip={title}
            onClick={isRare ? onOpen : undefined}
            className={clsx(
              'mp-cook-ing-chip',
              isRare && 'relative z-10 cursor-pointer',
              slot.quality === 'gold' && 'is-gold',
              slot.quality === 'purple' && 'is-purple',
            )}
          >
            {slotText}
          </span>
        );
      })}
    </>
  );
}

function CatalogBuffBadge({ recipe }: { recipe: CuisineRecipe }) {
  const { t } = useTranslation();
  if (recipe.buffFamily === 'none') {
    return (
      <span className="inline-flex items-center min-h-[24px] px-2 rounded-xs bg-bg-panel text-caption font-medium leading-tight text-text-secondary">
        {t('cookingWorkbench.pureStamina')}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center h-[24px] px-2 rounded-xs bg-[var(--mp-accent-soft)] text-accent text-caption font-semibold leading-none whitespace-nowrap max-w-full truncate">
      {getRecipeBuffLabel(recipe)}
    </span>
  );
}

function StaminaReadout({
  stamina,
  className,
}: {
  stamina: number | null;
  className?: string;
}) {
  const { t } = useTranslation();
  if (stamina === null) {
    return (
      <span className={clsx('text-caption text-text-muted whitespace-nowrap', className)}>
        {t('cookingWorkbench.staminaTbd')}
      </span>
    );
  }
  return (
    <div className={clsx('inline-flex items-center gap-1 whitespace-nowrap tabular-nums', className)}>
      <span className="text-body font-semibold leading-none text-text-secondary">
        {t('cookingWorkbench.staminaShort')}
      </span>
      <span className="inline-flex items-center text-reading font-bold leading-none text-text-primary tracking-[-0.02em]">
        <span className="text-body font-bold leading-none mr-[0.5px] -translate-y-[0.5px]">+</span>
        <span>{stamina}</span>
      </span>
    </div>
  );
}

interface CatalogCardProps {
  recipe: CuisineRecipe;
  onOpen: () => void;
  /** 当前账号下的菜谱状态（解锁、熟练度），可点击修改 */
  statusSlot?: ReactNode;
  /** 网格卡片右下角的按钮（如「+自动探索」） */
  actionSlot?: ReactNode;
}

/** Artideck 定稿网格卡 */
export function CookingCatalogGridCard({
  recipe,
  onOpen,
  statusSlot,
  actionSlot,
}: CatalogCardProps) {
  const displayName = getRecipeName(recipe);

  return (
    <article
      data-cooking-card={recipe.id}
      className="relative [container-type:inline-size] w-full min-w-0 mp-surface py-[14px] px-[clamp(14px,5cqi,18px)] flex flex-col gap-3 transition-colors hover:border-border-strong text-text-primary"
    >
      {/* Header: 72×72 品质图框 + 固定 3 行头部 */}
      <div className="flex items-start gap-[clamp(16px,5.5cqi,20px)] min-w-0">
        <div
          className={clsx(
            'w-[72px] h-[72px] rounded-panel p-1 inline-flex items-center justify-center shrink-0 overflow-hidden',
            `mp-cook-thumb-${recipe.quality}`,
          )}
        >
          <HandbookItemIcon
            name={recipe.name}
            size={64}
            className="!bg-transparent !p-0 !rounded-none"
          />
        </div>

        <div className="flex-1 min-w-0 min-h-[72px] pt-[1px] flex flex-col gap-[5px]">
          <button
            type="button"
            onClick={onOpen}
            className="text-left pr-[14px] text-heading font-bold text-text-primary truncate hover:underline after:absolute after:inset-0 after:rounded-panel"
          >
            {displayName}
          </button>

          {/* Row 2: 菜系… → 分类（品质看图框底色，不再重复文字） */}
          <div className="flex items-center flex-wrap gap-1">
            {recipe.tags.map((tag) => (
              <span key={tag} className="mp-cook-tag">
                {getRecipeTagLabel(tag)}
              </span>
            ))}
            <span className="mp-cook-tag">{getCategoryLabel(recipe.category)}</span>
          </div>

          {/* Row 3: 状态（无值仍占位保齐高度）；解锁条件在详情里 */}
          <div className="flex items-center gap-1 min-h-[18px] whitespace-nowrap overflow-hidden">
            {statusSlot}
          </div>
        </div>
      </div>

      {/* Keep both rows aligned when a localized label exceeds the thumbnail width. */}
      <div className="grid grid-cols-[minmax(80px,max-content)_minmax(0,1fr)] items-start gap-y-3 gap-x-2">
        <CookingApplianceCell appliance={recipe.appliance} size="card" />
        <div className="flex min-w-0 flex-wrap items-center gap-[5px]">
          <StaticIngredientChips recipe={recipe} onOpen={onOpen} />
        </div>
        <StaminaReadout stamina={recipe.stamina} className="h-[24px]" />
        <div className="flex min-w-0 items-center gap-2">
          <CatalogBuffBadge recipe={recipe} />
          {actionSlot && <span className="ml-auto shrink-0">{actionSlot}</span>}
        </div>
      </div>

    </article>
  );
}

/** 单 DOM 容器响应式列表行：通过 @container cooklist 在 L1(≥940) / L2(480–939) / 手机(<480) 间零重复节点切换 */
function CookingCatalogListRow({
  recipe,
  onOpen,
  statusSlot,
}: CatalogCardProps) {
  const displayName = getRecipeName(recipe);

  return (
    <article
      data-cooking-list-row={recipe.id}
      className="mp-cook-list-row relative min-w-0 mp-surface transition-colors hover:border-border-strong text-text-primary"
    >
      {/* 1. 菜品图框 + 标题与标签 */}
      <div className="mp-cook-row-dish">
        <div
          className={clsx(
            'mp-cook-row-thumb inline-flex items-center justify-center shrink-0 overflow-hidden',
            `mp-cook-thumb-${recipe.quality}`,
          )}
        >
          <HandbookItemIcon
            name={recipe.name}
            size={64}
            className="!w-full !h-full !bg-transparent !p-0 !rounded-none"
          />
        </div>
        <div className="mp-cook-row-info">
          <div className="mp-cook-row-title-line">
            <button
              type="button"
              onClick={onOpen}
              className="mp-cook-row-name text-left font-bold text-text-primary truncate hover:underline after:absolute after:inset-0 after:rounded-panel"
            >
              {displayName}
            </button>
          </div>
          <div className="flex items-center flex-wrap gap-1">
            {statusSlot}
            {recipe.tags.map((tag) => (
              <span key={tag} className="mp-cook-tag">
                {getRecipeTagLabel(tag)}
              </span>
            ))}
            <span className="mp-cook-tag">{getCategoryLabel(recipe.category)}</span>
          </div>
        </div>
      </div>

      {/* 2. 厨具 */}
      <div className="mp-cook-row-app">
        <CookingApplianceCell appliance={recipe.appliance} size="list" />
      </div>

      {/* 3. 静态食材芯片 */}
      <div className="mp-cook-row-ings">
        <StaticIngredientChips recipe={recipe} onOpen={onOpen} />
      </div>

      {/* 4–5. 力气 / Buff（L1 下 display:contents 直入网格，L2 组成底栏，手机单独一行） */}
      <div className="mp-cook-row-bottom">
        <div className="mp-cook-row-benefit">
          <div className="mp-cook-row-stamina">
            <StaminaReadout stamina={recipe.stamina} />
          </div>
          <div className="mp-cook-row-buff">
            <CatalogBuffBadge recipe={recipe} />
          </div>
        </div>
      </div>
    </article>
  );
}

export function CookingCatalogList({
  recipes,
  onOpen,
  renderStatus,
}: {
  recipes: readonly CuisineRecipe[];
  onOpen: (recipeId: string) => void;
  renderStatus?: (recipeId: string) => ReactNode;
}) {
  const { t } = useTranslation();

  return (
    <section data-cooking-list-stage="true" className="mp-cook-list-stage">
      <div className="mp-cook-l1-head text-caption font-semibold text-text-muted tracking-[0.01em]">
        <span>{t('cookingWorkbench.listColDish')}</span>
        <span>{t('cookingWorkbench.appliance')}</span>
        <span>{t('cookingWorkbench.listColIngredients')}</span>
        <span>{t('cookingWorkbench.buff')}</span>
        <span className="text-right">{t('cookingWorkbench.listColStamina')}</span>
      </div>
      <div className="mp-cook-list-rows">
        {recipes.map((recipe) => {
          return (
            <CookingCatalogListRow
              key={recipe.id}
              recipe={recipe}
              onOpen={() => onOpen(recipe.id)}
              statusSlot={renderStatus?.(recipe.id)}
            />
          );
        })}
      </div>
    </section>
  );
}
