import { useTranslation } from 'react-i18next';
import { getRecipeName, LEGACY_RECIPE_ID_MAP } from '@/utils/cuisineRecipes';
import { CROP_CATALOG, type CropDef } from '@/utils/cropPlanting';
import { cropDetails, dreamcrownNotes, recipesForCrop } from '@/utils/handbookCrops';
import { isVietnameseLanguage, localizedItemName, readKnownProgress } from '@/utils/handbook';
import { cuisineById } from '@/utils/handbookCooking';
import { localizeFlowerText } from '@/utils/handbookFlowers';
import { HandbookItemIcon } from './HandbookItemIcon';
import { HandbookHero, HandbookLink, HandbookSection, handbookControl } from './HandbookUI';

const recipeIds = new Set([...cuisineById.keys(), ...Object.keys(LEGACY_RECIPE_ID_MAP)]);

function PlantingGrid({ names, label }: { names: string[]; label: string }) {
  return (
    <figure className="w-fit space-y-2 rounded-lg bg-bg-secondary p-3">
      <figcaption className="text-xs font-semibold">{label}</figcaption>
      <div className="grid grid-cols-3 gap-1" role="img" aria-label={names.join(' · ')}>
        {names.map((name, index) => <HandbookItemIcon key={index} name={name} size={39} />)}
      </div>
    </figure>
  );
}

interface Props {
  crop: CropDef;
  owned: ReadonlySet<number>;
  onToggle: (id: number) => void;
  onRadiant: () => void;
  onRecipe?: (id: string) => void;
}

const VI_DREAMCROWN_NOTES: Readonly<Record<string, { title: string; body: string }>> = {
  bountiful: {
    title: 'Trồng cùng loại → Tươi Tốt',
    body: 'Trồng cùng một loại cây xung quanh sẽ dễ ra cây Tươi Tốt hơn. Ruộng trồng cùng loại được tưới nước mỗi ngày khi chín có khả năng mọc ra quả Tươi Tốt kích thước lớn.',
  },
  odd: {
    title: 'Trồng xen kẽ → Kỳ Dị',
    body: 'Trồng xen kẽ nhiều loại cây khác nhau xung quanh sẽ dễ ra cây Kỳ Dị hơn. Ruộng trồng xen kẽ được tưới nước mỗi ngày khi chín có khả năng ra quả Kỳ Dị có màu sắc hoặc hình dáng lạ.',
  },
  'community-dig': {
    title: 'Dùng xẻng đào cây đột biến',
    body: 'Cây Tươi Tốt và Kỳ Dị cần dùng xẻng đào cất vào túi rồi mới mang đi trồng ghép; nếu hái trực tiếp sẽ chỉ nhận quả và mất cây.',
  },
  'community-dreamcrown': {
    title: 'Cách trồng Vua Mộng Ảo',
    body: 'Ghép 1 cây Tươi Tốt và 1 cây Kỳ Dị cùng loại ở hai ô kề nhau, trồng bổ sung cây giống thường cùng loại xung quanh và tưới nước mỗi ngày để có cơ hội mọc Vua Mộng Ảo. Khi thành công, Vua Mộng Ảo chiếm 4 ô (2×2) và tiêu hao cây Tươi Tốt, Kỳ Dị ban đầu (một số hướng dẫn ghi nhận bố cục 2×2 hoặc 2×3 và yêu cầu Trồng trọt cấp 6).',
  },
  'community-stunted': {
    title: 'Nguồn gốc cây Nhỏ Còm',
    body: 'Theo kinh nghiệm cộng đồng, thiếu nước tưới có thể khiến cây thoái hóa thành dạng Nhỏ Còm. Trong game cũng nhắc: tưới nước hợp lý giúp cây trồng tràn đầy sức sống hơn.',
  },
};

export function CropHandbookDetail({ crop, owned, onToggle, onRadiant, onRecipe }: Props) {
  const { t, i18n } = useTranslation();
  const isVi = isVietnameseLanguage(i18n.language || '');
  const detail = cropDetails[crop.seedId];
  const knownRecipes = readKnownProgress('maapetit-cuisine-owned-v1', recipeIds);
  for (const [oldId, id] of Object.entries(LEGACY_RECIPE_ID_MAP)) {
    if (knownRecipes.has(oldId)) knownRecipes.add(id);
  }
  const recipes = recipesForCrop(crop.seedId);
  if (!detail) return null;
  const seedName = localizedItemName(detail.seedName, detail.seedEnName, i18n.language);
  const getFruit = (tier: string) => crop.fruits.find((fruit) => fruit.id === detail.fruits[tier]);
  const normal = getFruit('normal');
  const dream = getFruit('dreamcrown');
  const odd = getFruit('odd');
  const bountiful = getFruit('bountiful');
  const mixed = CROP_CATALOG.filter((entry) => entry.seedId !== crop.seedId).slice(0, 8)
    .map((entry) => cropDetails[entry.seedId]?.seedName ?? entry.name);
  mixed.splice(4, 0, detail.seedName);
  const guideIds = ['bountiful', 'odd', 'community-dig', 'community-dreamcrown', 'community-stunted'];
  return (
    <div className="space-y-4">
      <HandbookHero name={localizedItemName(crop.name, detail.enName, i18n.language)} icon={crop.name}
        caption={isVi ? undefined : [crop.name, detail.twName, detail.enName].filter(Boolean).join(' · ')}>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          {dream && <HandbookItemIcon name={dream.name} size={38} />}
          <span>{detail.seasonRaw === '1,12' ? t('handbook.labels.yearRound') : detail.seasonRaw} · {t('handbook.harvestRounds', { count: crop.rounds })}</span>
        </div>
        <div className="flex flex-wrap gap-2">
          {normal && <button type="button" className={handbookControl} aria-pressed={owned.has(normal.id)} onClick={() => onToggle(normal.id)}>
            {t(owned.has(normal.id) ? 'handbook.planted' : 'handbook.markPlanted')}
          </button>}
          {dream && <button type="button" className={handbookControl} aria-pressed={owned.has(dream.id)} onClick={() => onToggle(dream.id)}>
            {t(owned.has(dream.id) ? 'handbook.dreamOwned' : 'handbook.markDream')}
          </button>}
          <button type="button" className={handbookControl} onClick={onRadiant}>{t('handbook.toRadiant')}</button>
        </div>
      </HandbookHero>
      <HandbookSection title={t('handbook.dreamGuide')}>
        <ol className="space-y-4 text-sm">
          <li>
            <h4 className="font-semibold">1. {t('handbook.dreamStepOne')}</h4>
            <div className="mt-2 flex flex-wrap gap-3">
              <PlantingGrid label={t('handbook.sameCrop')} names={Array<string>(9).fill(detail.seedName)} />
              <PlantingGrid label={t('handbook.mixedCrop')} names={mixed} />
            </div>
          </li>
          <li>
            <h4 className="font-semibold">2. {t('handbook.dreamStepTwo')}</h4>
            <PlantingGrid label={t('handbook.adjacent')} names={[
              detail.seedName, bountiful?.name ?? crop.name, detail.seedName,
              detail.seedName, odd?.name ?? crop.name, detail.seedName,
            ]} />
          </li>
          <li>
            <h4 className="font-semibold">3. {t('handbook.dreamStepThree')}</h4>
            <p className="flex flex-wrap items-center gap-2 text-text-secondary">
              {dream && <HandbookItemIcon name={dream.name} size={42} />}
              {t('handbook.dreamSpace', { price: crop.kingPrice })}
            </p>
          </li>
        </ol>
        <details>
          <summary className="cursor-pointer text-sm font-medium">{t('handbook.guideSources')}</summary>
          {dreamcrownNotes.filter((entry) => guideIds.includes(entry.id)).map((entry) => {
            const viNote = isVi ? VI_DREAMCROWN_NOTES[entry.id] : undefined;
            return (
              <p className="mt-2 text-xs text-text-secondary" key={entry.id}>
                {viNote ? `${viNote.title} · ${viNote.body}` : `${entry.title} · ${entry.body}`}
              </p>
            );
          })}
        </details>
      </HandbookSection>
      <HandbookSection title={t('handbook.cropInfo')}>
        <HandbookLink icon={detail.seedName}>
          {seedName}
          {!isVi && seedName !== detail.seedEnName ? ` · ${detail.seedEnName}` : ''}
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
