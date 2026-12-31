import { DisclosureSummary } from '@/components/ui/Disclosure';
import { useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { getRecipeName } from '@/catalog/recipes';
import { CROP_CATALOG, type CropDef } from '@/catalog/cropPlanting';
import { dreamcrownGuide } from '@/catalog/dreamcrownGuide';
import { cropDetails, recipesForCrop } from '@/catalog/handbookCrops';
import { uiLanguage } from '@/i18n';
import { localizedItemName } from '@/catalog/gameNames';
import { collectedRecipeIds } from '@/records/cooking';
import { useCookingRecordStore } from '@/records/cooking/store';
import { isMarked, type Marked } from '@/records/marks';
import { localizeFlowerText } from '@/catalog/handbookFlowers';
import { HandbookItemIcon } from '@/components/items/HandbookItemIcon';
import { HandbookSection, handbookControl } from '@/components/ui/HandbookUI';
import { HandbookHero, HandbookLink } from '@/components/items/HandbookItem';

interface PlantingItem {
  name: string;
  label: string;
}

function PlantingGrid({
  items,
  label,
  columns = 3,
  emptyLabel,
}: {
  items: ReadonlyArray<PlantingItem | null>;
  label: string;
  columns?: 2 | 3;
  emptyLabel?: string;
}) {
  return (
    <figure className="w-fit space-y-2 rounded-lg bg-bg-secondary p-3">
      <figcaption className="text-xs font-semibold">{label}</figcaption>
      <div className={columns === 2 ? 'grid w-fit grid-cols-2 gap-1' : 'grid w-fit grid-cols-3 gap-1'}>
        {items.map((item, index) => item ? (
          <HandbookItemIcon key={index} {...item} size={39} />
        ) : (
          <div
            key={index}
            data-crop-empty-slot="true"
            data-mp-tooltip={emptyLabel}
            aria-label={emptyLabel}
            className="flex h-[39px] w-[39px] items-center justify-center overflow-hidden rounded-lg border border-dashed border-border bg-bg-primary/60 px-0.5 text-micro font-semibold leading-none text-text-secondary"
          >
            <span className="truncate">{emptyLabel}</span>
          </div>
        ))}
      </div>
    </figure>
  );
}

interface Props {
  crop: CropDef;
  owned: Marked<number>;
  onToggle: (id: number) => void;
  onRadiant: () => void;
  onRecipe?: (id: string) => void;
}

export function CropHandbookDetail({ crop, owned, onToggle, onRadiant, onRecipe }: Props) {
  const { t, i18n } = useTranslation();
  // 「可以做的菜」上的勾：料理食谱工作台当前账号的图鉴收集
  const cuisineRecord = useCookingRecordStore((state) => state.record);
  const knownRecipes = useMemo(() => collectedRecipeIds(cuisineRecord), [cuisineRecord]);
  useEffect(() => {
    if (!useCookingRecordStore.getState().record) void useCookingRecordStore.getState().load();
  }, []);
  const lang = uiLanguage(i18n.language);
  const detail = cropDetails[crop.seedId];
  const recipes = recipesForCrop(crop.seedId);
  if (!detail) return null;
  const plantingItem = (name: string, enName?: string): PlantingItem => ({
    name,
    label: localizedItemName(name, enName, lang),
  });
  const seed = plantingItem(detail.seedName, detail.seedEnName);
  const getFruit = (tier: string) => crop.fruits.find((fruit) => fruit.id === detail.fruits[tier]);
  const normal = getFruit('normal');
  const dream = getFruit('dreamcrown');
  const dreamIcon = dream && plantingItem(dream.name);
  const odd = getFruit('odd');
  const bountiful = getFruit('bountiful');
  const mixed = CROP_CATALOG.filter((entry) => entry.seedId !== crop.seedId).slice(0, 8)
    .map((entry) => {
      const entryDetail = cropDetails[entry.seedId];
      return plantingItem(entryDetail?.seedName ?? entry.name, entryDetail?.seedEnName);
    });
  mixed.splice(4, 0, seed);
  return (
    <div className="space-y-4">
      <HandbookHero name={localizedItemName(crop.name, detail.enName, lang)} icon={crop.name}>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          {dreamIcon && <HandbookItemIcon {...dreamIcon} size={38} />}
          <span>{detail.seasonRaw === '1,12' ? t('handbook.labels.yearRound') : detail.seasonRaw} · {t('handbook.harvestRounds', { count: crop.rounds })}</span>
        </div>
        <div className="flex flex-wrap gap-2">
          {normal && <button type="button" className={handbookControl} aria-pressed={isMarked(owned, normal.id) ?? undefined} disabled={!owned} onClick={() => onToggle(normal.id)}>
            {t(isMarked(owned, normal.id) ? 'handbook.planted' : 'handbook.markPlanted')}
          </button>}
          {dream && <button type="button" className={handbookControl} aria-pressed={isMarked(owned, dream.id) ?? undefined} disabled={!owned} onClick={() => onToggle(dream.id)}>
            {t(isMarked(owned, dream.id) ? 'handbook.dreamOwned' : 'handbook.markDream')}
          </button>}
          <button type="button" className={handbookControl} onClick={onRadiant}>{t('handbook.toRadiant')}</button>
        </div>
      </HandbookHero>
      <HandbookSection title={t('handbook.dreamGuide')}>
        <ol className="space-y-4 text-sm">
          <li>
            <h4 className="font-semibold">1. {t('handbook.dreamStepOne')}</h4>
            <div className="mt-2 flex flex-wrap gap-3">
              <PlantingGrid label={t('handbook.sameCrop')} items={Array<PlantingItem>(9).fill(seed)} />
              <PlantingGrid label={t('handbook.mixedCrop')} items={mixed} />
            </div>
          </li>
          <li>
            <h4 className="font-semibold">2. {t('handbook.dreamStepTwo')}</h4>
            <PlantingGrid
              columns={2}
              label={t('handbook.adjacent')}
              emptyLabel={t('cropWorkbench.cellEmpty')}
              items={[
                plantingItem(bountiful?.name ?? crop.name),
                plantingItem(odd?.name ?? crop.name),
                seed,
                null,
              ]}
            />
          </li>
          <li>
            <h4 className="font-semibold">3. {t('handbook.dreamStepThree')}</h4>
            <p className="flex flex-wrap items-center gap-2 text-text-secondary">
              {dreamIcon && <HandbookItemIcon {...dreamIcon} size={42} />}
              {t('handbook.dreamSpace', { price: crop.kingPrice })}
            </p>
          </li>
        </ol>
        <details>
          <DisclosureSummary className="text-sm font-medium">{t('handbook.guideSources')}</DisclosureSummary>
          {dreamcrownGuide(lang).map(({ id, title, body }) => (
            <p className="mt-2 text-xs text-text-secondary" key={id}>{title} · {body}</p>
          ))}
        </details>
      </HandbookSection>
      <HandbookSection title={t('handbook.cropInfo')}>
        <HandbookLink icon={detail.seedName}>
          {seed.label}
        </HandbookLink>
        {detail.seedShop.map((shop) => (
          <p className="text-sm" key={shop.name}>
            {localizeFlowerText(shop.name, t, i18n.language) ?? shop.name} · {shop.prices.join(' / ')}{' '}
            {localizeFlowerText(shop.currency, t, i18n.language) ?? shop.currency}
          </p>
        ))}
        <p className="text-sm text-text-secondary">{t('handbook.cropMetrics', { stages: crop.stages, rounds: crop.rounds, fruits: detail.maxFruits })}</p>
        <p className="text-xs text-text-secondary">{t('handbook.stagesHint')}</p>
      </HandbookSection>
      <HandbookSection title={`${t('handbook.cropRecipes')} · ${recipes.length}`}>
        <div className="flex flex-wrap gap-2">
          {recipes.map((recipe) => <HandbookLink key={recipe.id} icon={recipe.name} onClick={onRecipe && (() => onRecipe(recipe.id))}>
            {getRecipeName(recipe)} {knownRecipes.has(recipe.id) && '✓'}
          </HandbookLink>)}
        </div>
      </HandbookSection>
    </div>
  );
}
