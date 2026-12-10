import { useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  formatMaterialCost, formatStaminaPerCoin, getApplianceLabel, getCategoryLabel, getQualityLabel,
  getRecipeMaterialCost, getRecipeName, getRecipeNote, getSlotLabel, getStaminaPerCoin, type CuisineRecipe,
} from '@/utils/cuisineRecipes';
import type { SlotSelections } from '@/utils/materialPrices';
import { handbookName } from '@/utils/handbook';
import { cookingDetails, cookingItems, relatedRecipes } from '@/utils/handbookCooking';
import { neighborById } from '@/utils/handbookNeighbors';
import { HandbookHero, HandbookLink, HandbookSection, handbookControl } from './HandbookUI';

interface Props {
  recipe: CuisineRecipe;
  owned: ReadonlySet<string>;
  buff: ReactNode;
  slotSelections?: SlotSelections;
  onToggleOwned: () => void;
  onRecipe: (id: string) => void;
  onIngredient: (id: string) => void;
  onNeighbor?: (id: string) => void;
}

export function CookingHandbookDetail({ recipe, owned, buff, slotSelections, onToggleOwned, onRecipe, onIngredient, onNeighbor }: Props) {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? i18n.language;
  const [expanded, setExpanded] = useState<number[]>([]);
  const detail = cookingDetails[recipe.name];
  const similar = useMemo(() => relatedRecipes(recipe), [recipe]);
  const materialCost = getRecipeMaterialCost(recipe, slotSelections);
  const efficiency = getStaminaPerCoin(recipe, slotSelections);
  const learned = owned.has(recipe.id);
  const category = getCategoryLabel(recipe.category);
  const quality = getQualityLabel(recipe.quality);
  const name = getRecipeName(recipe);
  const level = detail?.level ? t('handbook.cookingLevel', { level: detail.level }) : null;
  const unlock = detail?.unlockSource || level || (detail?.unlockKind === 'freeCooking' ? t('handbook.freeCooking') : getRecipeNote(recipe)) || t('handbook.recipeSource');
  return (
    <div className="space-y-4">
      <HandbookHero name={name} icon={recipe.name} caption={detail ? [detail.enName, detail.twName].filter(Boolean).join(' · ') : undefined}>
        <p className="text-sm font-semibold text-text-primary">{category} · {quality}</p>
        {detail?.description && <p className="text-sm text-text-secondary">{handbookName(detail.description, language)}</p>}
        <div className="flex flex-wrap items-center gap-2 text-sm">
          {recipe.stamina !== null && <span>{t('handbook.stamina', { value: recipe.stamina })}</span>}
          {materialCost !== null && <span>{t('handbook.price', { price: formatMaterialCost(materialCost) })}</span>}
          {efficiency !== null && <span>{t('cookingWorkbench.staminaPerCoin', { ratio: formatStaminaPerCoin(efficiency) })}</span>}
          {buff}
        </div>
        <div className="flex flex-wrap gap-2 text-sm">
          <span className="rounded-lg bg-bg-tertiary p-2">{getApplianceLabel(recipe.appliance)}</span>
          <span className="rounded-lg bg-bg-tertiary p-2">{level || unlock}</span>
          <button type="button" aria-pressed={learned} onClick={onToggleOwned} className={handbookControl}>
            {t(learned ? 'handbook.unlocked' : 'handbook.markUnlocked')}
          </button>
        </div>
      </HandbookHero>
      <HandbookSection title={t('handbook.ingredients')}>
        <p className="text-sm font-medium">{recipe.ingredients.length
          ? `${recipe.ingredients.map(getSlotLabel).join(' + ')} → ${name}`
          : t('cookingWorkbench.noFixedIngredients')}</p>
        {(detail?.notes ?? []).map((note) => <p className="text-xs text-text-secondary" key={note}>{note}</p>)}
        {detail?.slotItems.map((ids, index) => {
          if (!ids.length) return null;
          const open = expanded.includes(index);
          return (
            <div key={index} className="space-y-2 rounded-lg border border-border p-3">
              <h4 className="text-sm font-semibold">{t('handbook.ingredientSlot', { index: index + 1, count: ids.length })}</h4>
              <div className="flex flex-wrap gap-2">
                {(open ? ids : ids.slice(0, 8)).map((id) => {
                  const item = cookingItems[id];
                  return item && <HandbookLink key={id} icon={item.name} onClick={() => onIngredient(id)}>
                    {language.startsWith('zh') ? item.name : item.enName || item.name} · {item.price}
                  </HandbookLink>;
                })}
              </div>
              {ids.length > 8 && <button type="button" className={handbookControl} aria-expanded={open}
                onClick={() => setExpanded((previous) => open ? previous.filter((value) => value !== index) : [...previous, index])}>
                {t(open ? 'handbook.collapse' : 'handbook.expand', { count: ids.length })}
              </button>}
            </div>
          );
        })}
      </HandbookSection>
      <HandbookSection title={t('handbook.recipeProgress')}>
        <p className="text-sm">{unlock}</p>
        {detail?.learnXp != null && <p className="text-sm">{t('handbook.learnXp', { value: detail.learnXp })}</p>}
        {detail?.cookXp != null && <p className="text-sm">{t('handbook.cookXp', { value: detail.cookXp })}</p>}
      </HandbookSection>
      {detail && <HandbookSection title={t('handbook.gifts')}>
        {detail.favor != null && <p className="text-sm">{t('handbook.favor', { value: detail.favor })}</p>}
        {([['喜爱', 'love'], ['好感', 'like'], ['反感', 'dislike']] as const).map(([response, key]) => {
          const matches = detail.giftReactions.flatMap(({ neighborId, rules }) => {
            const neighbor = neighborById.get(neighborId);
            const applicable = rules.filter((rule) => rule.response === response);
            return neighbor && applicable.length ? [{ neighbor, applicable }] : [];
          });
          if (!matches.length) return null;
          return <div key={key} className="space-y-2">
            <h4 className="text-xs font-semibold text-text-secondary">{t(`handbook.${key}`)}</h4>
            <div className="flex flex-wrap gap-2">{matches.map(({ neighbor, applicable }) => (
              <HandbookLink key={neighbor.id} icon={neighbor.names['zh-CN']} onClick={onNeighbor && (() => onNeighbor(neighbor.id))}>
                {handbookName(neighbor.names, language)} · {applicable.map((rule) => (rule.matchType === '标签' ? '#' : '') + handbookName(rule.names, language)).join(' · ')}
              </HandbookLink>
            ))}</div>
          </div>;
        })}
        <p className="text-xs text-text-secondary">{t('handbook.giftTags')}</p>
      </HandbookSection>}
      {similar.length > 0 && <HandbookSection title={t('handbook.relatedRecipes')}>
        <div className="flex flex-wrap gap-2">{similar.map((item) => (
          <HandbookLink key={item.id} icon={item.name} onClick={() => onRecipe(item.id)}>
            {getRecipeName(item)} {owned.has(item.id) && '✓'}
          </HandbookLink>
        ))}</div>
      </HandbookSection>}
    </div>
  );
}
