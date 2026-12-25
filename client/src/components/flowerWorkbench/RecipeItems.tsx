import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowRight, Check, Plus, Wand2 } from 'lucide-react';
import clsx from 'clsx';
import { MAX_FLOWER_STOCK } from '@/utils/flowerBoard';
import {
  flowerKey, getFlowerIconName, type BreedingTreeNode, type FlowerColorId, type FlowerFamilyId, type FlowerRecipe,
} from '@/utils/flowerHybrid';
import { getColorName, getFlowerDisplayName } from '@/utils/flowerLabels';
import { isShopFlower, shopSeedName } from '@/catalog/handbookFlowers';
import { ColorChip } from '../FlowerColorChip';
import { ShopSearchButton } from '@/components/items/ShopSearchButton';
import { HandbookItemIcon } from '@/components/items/HandbookItemIcon';

function qualityThumbClass(quality: string) {
  if (quality === 'gold') {
    return 'mp-chip-gold';
  }
  if (quality === 'purple') {
    return 'mp-chip-purple';
  }
  if (quality === 'blue') {
    return 'mp-chip-blue';
  }
  return 'bg-bg-panel border-border/70';
}

function qualityMetaTagClass(quality: string) {
  if (quality === 'gold') {
    return 'mp-chip-gold font-semibold';
  }
  if (quality === 'purple') {
    return 'mp-chip-purple font-semibold';
  }
  if (quality === 'blue') {
    return 'mp-chip-blue font-semibold';
  }
  return 'bg-bg-panel text-text-secondary font-medium';
}

/**
 * 花卡片的图标：亮着是已收集、灰的是还没收集，点图标切换；右下角是手头数量（游戏仓库格子的样子），
 * 点它就地改，填了大于 0 的数自动算收集。没有数量时只在悬停卡片时露出「+」。
 */
function FlowerStockThumb({
  name,
  icon,
  quality,
  owned,
  stock,
  unlimited,
  onToggleOwned,
  onStock,
  className,
  iconClassName,
}: {
  name: string;
  icon: string;
  quality: string;
  owned: boolean;
  stock: number;
  /** 格连商店能买，要多少有多少：角上标 ∞，不填数量 */
  unlimited: boolean;
  onToggleOwned: () => void;
  onStock: (count: number) => void;
  className: string;
  iconClassName?: string;
}) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  const done = useRef(false);
  const commit = (raw: string) => {
    if (done.current) return;
    done.current = true;
    setEditing(false);
    const value = raw.trim() === '' ? 0 : Number(raw);
    if (Number.isFinite(value)) onStock(Math.max(0, Math.min(MAX_FLOWER_STOCK, Math.round(value))));
  };
  return (
    <div className={clsx('relative z-10 shrink-0', className)}>
      <button
        type="button"
        aria-pressed={owned}
        aria-label={`${t('handbook.markOwned')} · ${name}`}
        title={t('handbook.markOwned')}
        onClick={onToggleOwned}
        data-flower-collected={owned ? 'yes' : 'no'}
        className={clsx(
          'w-full h-full border inline-flex items-center justify-center overflow-hidden transition-colors rounded-[inherit] p-[inherit]',
          owned ? qualityThumbClass(quality) : 'bg-bg-panel border-border/70',
        )}
      >
        <HandbookItemIcon
          name={icon}
          size={64}
          className={clsx(iconClassName, !owned && 'grayscale opacity-40')}
        />
      </button>
      {unlimited ? (
        <span
          title={t('flowerWorkbench.shopUnlimited')}
          aria-label={t('flowerWorkbench.shopUnlimited')}
          data-flower-stock="unlimited"
          className="absolute -right-2 -bottom-2 min-w-6 h-5 px-1.5 rounded-full border border-border-strong bg-bg-secondary inline-flex items-center justify-center text-caption font-semibold text-text-primary"
        >
          ∞
        </span>
      ) : editing ? (
        <input
          autoFocus
          type="number"
          min={0}
          max={MAX_FLOWER_STOCK}
          inputMode="numeric"
          defaultValue={stock || ''}
          placeholder="0"
          aria-label={t('flowerWorkbench.stockEdit', { name })}
          onFocus={(event) => event.currentTarget.select()}
          onKeyDown={(event) => {
            if (event.key === 'Enter') commit(event.currentTarget.value);
            if (event.key === 'Escape') {
              // 只撤销这次编辑：不让弹窗的 Esc 连工作台一起关掉
              event.preventDefault();
              event.stopPropagation();
              done.current = true;
              setEditing(false);
            }
          }}
          onBlur={(event) => commit(event.currentTarget.value)}
          data-flower-stock-input
          className="absolute -right-2 -bottom-2 w-14 h-6 rounded-md border border-accent bg-bg-primary px-1.5 text-right text-caption tabular-nums text-text-primary"
        />
      ) : (
        <button
          type="button"
          onClick={() => {
            done.current = false;
            setEditing(true);
          }}
          aria-label={t('flowerWorkbench.stockEdit', { name })}
          title={t('flowerWorkbench.stockEdit', { name })}
          data-flower-stock={stock}
          className={clsx(
            'absolute -right-2 -bottom-2 min-w-6 h-5 px-1.5 rounded-full border bg-bg-secondary inline-flex items-center justify-center text-caption font-semibold tabular-nums transition-opacity',
            stock > 0
              ? 'border-border-strong text-text-primary'
              // 能悬停时没填的「+」平时藏着；触屏没有悬停，一直显示
              : 'border-border text-text-muted [@media(hover:hover)]:opacity-0 group-hover/flower:opacity-100 focus-visible:opacity-100',
          )}
        >
          {stock > 0 ? `×${stock}` : <Plus className="h-3 w-3" />}
        </button>
      )}
    </div>
  );
}

interface FlowerRecipeItemProps {
  family: FlowerFamilyId;
  color: FlowerColorId;
  generation: number;
  name: string;
  quality: string;
  genText: string;
  price?: number;
  source?: string | null;
  recipe?: FlowerRecipe;
  isOwned: boolean;
  stock: number;
  onOpen: () => void;
  onToggleOwned: () => void;
  onStock: (count: number) => void;
  onSimulate: (recipe: FlowerRecipe) => void;
  /** 格连商店的花：「格连商店」小字右边的按钮去聚合站搜种子 */
  onShopSearch?: (query: string) => void;
}

/** 商店卖种子的花才有「聚合站」按钮 */
function SeedShopButton({ family, color, onShopSearch }: {
  family: FlowerFamilyId; color: FlowerColorId; onShopSearch?: (query: string) => void;
}) {
  const seedName = shopSeedName(family, color);
  return seedName && onShopSearch ? <ShopSearchButton name={seedName} onSearch={onShopSearch} /> : null;
}

export function FlowerRecipeCard({
  family,
  color,
  generation,
  name,
  quality,
  genText,
  price,
  source,
  recipe,
  isOwned,
  stock,
  onOpen,
  onToggleOwned,
  onStock,
  onSimulate,
  onShopSearch,
}: FlowerRecipeItemProps) {
  const { t } = useTranslation();
  const fallbackSource =
    source ?? (generation ? t('handbook.pendingFormula') : t('flowerWorkbench.initialSource'));
  // 格连商店的花只放去聚合站的按钮，不再写「格连商店」
  const shopButton = !!onShopSearch && !!shopSeedName(family, color);

  return (
    <article
      data-flower-card={color}
      className="group/flower relative @container min-w-0 mp-surface py-3.5 px-[clamp(14px,5cqi,18px)] hover:border-border-strong transition-colors flex flex-col gap-3"
    >
      <div className="flex items-start gap-[clamp(16px,5.5cqi,20px)] min-w-0">
        <FlowerStockThumb
          name={name}
          icon={getFlowerIconName(family, color)}
          quality={quality}
          owned={isOwned}
          stock={stock}
          unlimited={isShopFlower(family, color)}
          onToggleOwned={onToggleOwned}
          onStock={onStock}
          className="w-[72px] h-[72px] rounded-panel p-1"
        />
        <div className="flex-1 min-w-0 min-h-[72px] pt-[1px] flex flex-col gap-[5px]">
          <button
            type="button"
            onClick={onOpen}
            className="text-heading font-bold text-text-primary pr-3.5 truncate text-left after:absolute after:inset-0 after:rounded-panel"
          >
            {name}
          </button>
          <div className="flex items-center gap-1 whitespace-nowrap overflow-hidden">
            <span
              className={clsx(
                'mp-badge shrink-0',
                qualityMetaTagClass(quality),
              )}
            >
              {t(`handbook.labels.${quality}`)}
            </span>
            <span className="mp-badge mp-badge-neutral font-medium text-text-secondary shrink-0">
              {genText}
            </span>
          </div>
          <div className="flex items-center gap-1 min-h-[18px] text-caption text-text-muted tabular-nums">
            {price ? (
              <span className="font-semibold text-text-primary">
                {t('flowerWorkbench.priceCoins', { price })}
              </span>
            ) : (
              <span className="truncate">{fallbackSource}</span>
            )}
          </div>
        </div>
      </div>

      <div className="mt-auto pt-1.5 flex items-center justify-between gap-2 text-caption">
        {recipe ? (
          <>
            <div className="flex items-center gap-1 min-w-0 overflow-hidden">
              <span className="inline-flex items-center gap-1 h-6 px-1.5 rounded-xs border border-border bg-bg-canvas text-text-primary min-w-0">
                <HandbookItemIcon name={getFlowerIconName(family, recipe.parentA)} size={15} />
                <span className="truncate">{getColorName(family, recipe.parentA)}</span>
              </span>
              <span className="text-text-muted shrink-0">+</span>
              <span className="inline-flex items-center gap-1 h-6 px-1.5 rounded-xs border border-border bg-bg-canvas text-text-primary min-w-0">
                <HandbookItemIcon name={getFlowerIconName(family, recipe.parentB)} size={15} />
                <span className="truncate">{getColorName(family, recipe.parentB)}</span>
              </span>
            </div>
            <button
              type="button"
              onClick={() => onSimulate(recipe)}
              className="relative z-10 mp-btn mp-btn-xs shrink-0"
            >
              {t('flowerWorkbench.simulateRecipe')}
            </button>
          </>
        ) : (
          <>
            {shopButton ? (
              <SeedShopButton family={family} color={color} onShopSearch={onShopSearch} />
            ) : (
              <span className="text-text-muted truncate">{fallbackSource}</span>
            )}
            {generation === 0 && (
              <span className="inline-flex items-center h-6 px-2 rounded-xs bg-bg-panel text-text-muted shrink-0">
                {t('flowerWorkbench.baseParent')}
              </span>
            )}
          </>
        )}
      </div>
    </article>
  );
}

export function FlowerRecipeListRow({
  family,
  color,
  generation,
  name,
  quality,
  genText,
  price,
  source,
  recipe,
  isOwned,
  stock,
  onOpen,
  onToggleOwned,
  onStock,
  onSimulate,
  onShopSearch,
}: FlowerRecipeItemProps) {
  const { t } = useTranslation();
  const fallbackSource =
    source ?? (generation ? t('handbook.pendingFormula') : t('flowerWorkbench.initialSource'));
  // 格连商店的花只放去聚合站的按钮，不再写「格连商店」
  const shopButton = !!onShopSearch && !!shopSeedName(family, color);

  return (
    <article
      data-flower-list-row={color}
      className="group/flower relative min-w-0 mp-surface hover:border-border-strong transition-colors py-3.5 px-4 @[940px]:py-2.5 @[940px]:px-3.5 @[1120px]:px-4 @[1400px]:px-5 flex flex-col gap-3 @[940px]:grid @[940px]:grid-cols-[262px_minmax(0,1fr)_96px_88px] @[1120px]:grid-cols-[292px_minmax(0,1fr)_110px_96px] @[1400px]:grid-cols-[332px_minmax(0,1fr)_124px_108px] @[940px]:items-center @[940px]:gap-3 @[1120px]:gap-3.5 @[1400px]:gap-5"
    >
      <div className="flex items-start gap-4 @[940px]:gap-3 min-w-0">
        <FlowerStockThumb
          name={name}
          icon={getFlowerIconName(family, color)}
          quality={quality}
          owned={isOwned}
          stock={stock}
          unlimited={isShopFlower(family, color)}
          onToggleOwned={onToggleOwned}
          onStock={onStock}
          className="w-[72px] h-[72px] rounded-panel p-1 @[940px]:w-[50px] @[940px]:h-[50px] @[1120px]:w-[54px] @[1120px]:h-[54px] @[1400px]:w-[58px] @[1400px]:h-[58px] @[940px]:rounded-md @[940px]:p-[3px]"
          iconClassName="!w-full !h-full"
        />
        <div className="flex-1 min-w-0 pt-[1px] flex flex-col gap-[5px]">
          <button
            type="button"
            onClick={onOpen}
            className="text-heading @[940px]:text-heading font-bold @[940px]:leading-5 text-text-primary pr-3.5 @[940px]:pr-0 truncate text-left after:absolute after:inset-0 after:rounded-panel"
          >
            {name}
          </button>
          <div className="flex flex-wrap items-center gap-1">
            <span
              className={clsx(
                'mp-badge',
                qualityMetaTagClass(quality),
              )}
            >
              {t(`handbook.labels.${quality}`)}
            </span>
            <span className="mp-badge mp-badge-neutral font-medium text-text-secondary">
              {genText}
            </span>
          </div>
          {price ? (
            <div
              data-flower-l2-price={color}
              className="flex @[940px]:hidden items-center min-h-[18px] text-caption font-semibold text-text-primary tabular-nums"
            >
              {t('flowerWorkbench.priceCoins', { price })}
            </div>
          ) : null}
        </div>
      </div>

      <div className="hidden @[940px]:flex items-center flex-wrap gap-1.5 min-w-0">
        {recipe ? (
          <>
            <span className="inline-flex items-center gap-1 h-6 px-2 rounded-xs border border-border bg-bg-canvas text-caption font-medium text-text-primary whitespace-nowrap">
              <HandbookItemIcon name={getFlowerIconName(family, recipe.parentA)} size={15} />
              <span>{getFlowerDisplayName(family, recipe.parentA)}</span>
            </span>
            <span className="text-xs text-text-muted">+</span>
            <span className="inline-flex items-center gap-1 h-6 px-2 rounded-xs border border-border bg-bg-canvas text-caption font-medium text-text-primary whitespace-nowrap">
              <HandbookItemIcon name={getFlowerIconName(family, recipe.parentB)} size={15} />
              <span>{getFlowerDisplayName(family, recipe.parentB)}</span>
            </span>
          </>
        ) : (
          <>
            {shopButton ? (
              <SeedShopButton family={family} color={color} onShopSearch={onShopSearch} />
            ) : (
              <span className="text-caption text-text-muted truncate">{fallbackSource}</span>
            )}
          </>
        )}
      </div>

      <div className="hidden @[940px]:block text-right text-body font-semibold text-text-primary tabular-nums whitespace-nowrap">
        {price ? t('flowerWorkbench.priceCoins', { price }) : '—'}
      </div>

      <div className="hidden @[940px]:flex justify-end relative z-10">
        {recipe ? (
          <button
            type="button"
            onClick={() => onSimulate(recipe)}
            className="mp-btn mp-btn-xs shrink-0"
          >
            {t('flowerWorkbench.simulateRecipe')}
          </button>
        ) : generation === 0 ? (
          <span className="inline-flex items-center h-6 px-2 rounded-xs bg-bg-panel text-caption text-text-muted whitespace-nowrap">
            {t('flowerWorkbench.baseParent')}
          </span>
        ) : (
          <span className="text-caption text-text-muted">—</span>
        )}
      </div>

      <div
        data-flower-l2-footer={color}
        className="mt-auto pt-1.5 flex @[940px]:hidden items-center justify-between gap-2 text-caption"
      >
        {recipe ? (
          <>
            <div className="flex items-center gap-1 min-w-0 overflow-hidden">
              <span className="inline-flex items-center gap-1 h-6 px-1.5 rounded-xs border border-border bg-bg-canvas text-text-primary min-w-0">
                <HandbookItemIcon name={getFlowerIconName(family, recipe.parentA)} size={15} />
                <span className="truncate">{getFlowerDisplayName(family, recipe.parentA)}</span>
              </span>
              <span className="text-text-muted shrink-0">+</span>
              <span className="inline-flex items-center gap-1 h-6 px-1.5 rounded-xs border border-border bg-bg-canvas text-text-primary min-w-0">
                <HandbookItemIcon name={getFlowerIconName(family, recipe.parentB)} size={15} />
                <span className="truncate">{getFlowerDisplayName(family, recipe.parentB)}</span>
              </span>
            </div>
            <button
              type="button"
              onClick={() => onSimulate(recipe)}
              className="relative z-10 mp-btn mp-btn-xs shrink-0"
            >
              {t('flowerWorkbench.simulateRecipe')}
            </button>
          </>
        ) : (
          <>
            {shopButton ? (
              <SeedShopButton family={family} color={color} onShopSearch={onShopSearch} />
            ) : (
              <span className="text-text-muted truncate">{fallbackSource}</span>
            )}
            {generation === 0 && (
              <span className="inline-flex items-center h-6 px-2 rounded-xs bg-bg-panel text-text-muted shrink-0">
                {t('flowerWorkbench.baseParent')}
              </span>
            )}
          </>
        )}
      </div>
    </article>
  );
}

export function BreedingTreeView({
  node,
  owned,
  onSimulateRecipe,
  depth = 0,
}: {
  node: BreedingTreeNode;
  owned: ReadonlySet<string>;
  onSimulateRecipe: (recipe: FlowerRecipe) => void;
  depth?: number;
}) {
  const { t } = useTranslation();
  const isOwned = owned.has(flowerKey(node.family, node.color));
  return (
    <div className={clsx('space-y-2.5', depth > 0 && 'ml-4 pl-4 border-l-2 border-accent/25')}>
      <div className="flex flex-wrap items-center gap-2">
        <ColorChip
          family={node.family}
          color={node.color}
          size={depth === 0 ? 'md' : 'sm'}
          showFamily={depth === 0}
        />
        <span className="rounded-md bg-bg-tertiary px-2 py-0.5 text-xs font-medium text-text-secondary">
          {node.isBase ? t('flowerWorkbench.baseSeed') : t('flowerWorkbench.hybridColor')}
        </span>
        {isOwned && (
          <span className="inline-flex items-center gap-1 rounded-md bg-success/15 px-2 py-0.5 text-xs font-semibold text-text-primary">
            <Check className="h-3.5 w-3.5" />
            {t('flowerWorkbench.owned')}
          </span>
        )}
      </div>
      {node.recipes.map(({ recipe, parentA, parentB }) => (
        <div
          key={recipe.id}
          className="p-3.5 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <ColorChip family={recipe.family} color={recipe.parentA} size="sm" />
              <span className="text-text-secondary font-bold">+</span>
              <ColorChip family={recipe.family} color={recipe.parentB} size="sm" />
              <ArrowRight className="h-4 w-4 text-text-secondary" />
              <ColorChip family={recipe.family} color={recipe.result} size="sm" />
            </div>
            <button
              type="button"
              onClick={() => onSimulateRecipe(recipe)}
              className="mp-btn mp-btn-sm"
            >
              <Wand2 className="h-3.5 w-3.5" />
              {t('flowerWorkbench.oneClickLayout')}
            </button>
          </div>
          {(!parentA.isBase || !parentB.isBase) && (
            <div className="space-y-2.5 pt-1">
              {!parentA.isBase && (
                <BreedingTreeView
                  node={parentA}
                  owned={owned}
                  onSimulateRecipe={onSimulateRecipe}
                  depth={depth + 1}
                />
              )}
              {!parentB.isBase && parentB.color !== parentA.color && (
                <BreedingTreeView
                  node={parentB}
                  owned={owned}
                  onSimulateRecipe={onSimulateRecipe}
                  depth={depth + 1}
                />
              )}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
