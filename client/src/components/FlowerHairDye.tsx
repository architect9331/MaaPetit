import { useState } from 'react';
import { ArrowRight, ArrowLeftRight, ChevronDown, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { matchesHandbookQuery } from '@/utils/handbook';
import { flowerPinyin } from '@/utils/handbookFlowers';
import { getFlowerIconName } from '@/utils/flowerHybrid';
import { getFlowerDisplayName, getFamilyName } from '@/utils/flowerLabels';
import {
  DYE_COLORS, dyeFlowers, getDyeRecipesByTarget, getDyeResultsByFlowers, getFlowersByDyeColor,
  type DyeColor, type DyeFlower, type DyeRecipe,
} from '@/utils/flowerHairDye';
import { HandbookItemIcon } from './handbook/HandbookItemIcon';
import { SearchInput } from './ui/SearchInput';
import { Segmented } from './ui/Segmented';
import { DyeSwatch, FlowerDyeMatrix } from './FlowerDyeMatrix';

function Formula({ recipe }: { recipe: DyeRecipe }) {
  return (
    <div className="inline-flex flex-wrap items-center gap-2 text-reading font-semibold text-text-primary">
      <DyeSwatch color={recipe.a} />
      <span className="text-text-muted">+</span>
      <DyeSwatch color={recipe.b} />
      <ArrowRight className="size-4 text-text-muted" />
      <DyeSwatch color={recipe.result} />
    </div>
  );
}

type ChooseFlower = (flower: DyeFlower) => void;

function FlowerRow({ flower, onClick }: { flower: DyeFlower; onClick: ChooseFlower }) {
  const { t } = useTranslation();
  const { family, color, colors, price, cost } = flower;
  return (
    <button type="button" onClick={() => onClick(flower)}
      className="flex w-full min-w-0 items-center gap-2 rounded-md p-2 text-left hover:bg-bg-hover transition-colors">
      <HandbookItemIcon name={getFlowerIconName(family, color)} size={36} />
      <span className="min-w-0 flex-1">
        <span className="block text-reading font-medium text-text-primary break-words">{getFlowerDisplayName(family, color)}</span>
        <span className="flex flex-wrap items-center gap-1.5 text-caption text-text-muted">
          {colors.map(c => <DyeSwatch key={c} color={c} dotOnly />)}
          {t('flowerWorkbench.priceCoins', { price })}
        </span>
      </span>
      <span className="shrink-0 text-reading font-semibold tabular-nums text-text-primary">×{cost}</span>
    </button>
  );
}

function Candidates({ color, onDetail }: { color: DyeColor; onDetail: ChooseFlower }) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const flowers = getFlowersByDyeColor(color);
  return (
    <div className="min-w-0 rounded-lg bg-bg-secondary p-2">
      <div className="flex flex-wrap items-center gap-2 px-2 py-1 text-body font-medium text-text-secondary">
        <DyeSwatch color={color} />
        <span className="text-caption text-text-muted">{t('flowerWorkbench.dye.pickOne')}</span>
      </div>
      {(expanded ? flowers : flowers.slice(0, 3)).map(flower =>
        <FlowerRow key={flower.sourceId} flower={flower} onClick={onDetail} />)}
      {flowers.length > 3 && (
        <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}
          className="flex w-full items-center justify-center gap-1 rounded-md py-1.5 text-body text-accent hover:bg-bg-hover">
          {expanded ? t('flowerWorkbench.dye.collapse') : t('flowerWorkbench.dye.showAll', { count: flowers.length })}
          <ChevronDown className={expanded ? 'size-4 rotate-180' : 'size-4'} />
        </button>
      )}
    </div>
  );
}

function RecipeCard({ recipe, onDetail }: { recipe: DyeRecipe; onDetail: ChooseFlower }) {
  return (
    <article className="mp-surface min-w-0 space-y-3 p-4">
      <div className="pr-8"><Formula recipe={recipe} /></div>
      <div className="grid gap-3 @[500px]:grid-cols-2">
        <Candidates color={recipe.a} onDetail={onDetail} />
        <Candidates color={recipe.b} onDetail={onDetail} />
      </div>
    </article>
  );
}

function ByColor({ target, onChange, onDetail }: {
  target: DyeColor; onChange: (color: DyeColor) => void; onDetail: ChooseFlower;
}) {
  const { t } = useTranslation();
  const recipes = getDyeRecipesByTarget(target);
  return (
    <>
      <div className="flex flex-wrap gap-2">
        {DYE_COLORS.map(color => (
          <button type="button" key={color} className="mp-dex-chip" aria-pressed={target === color} onClick={() => onChange(color)}>
            <DyeSwatch color={color} />
          </button>
        ))}
      </div>
      <h3 aria-live="polite" className="text-heading font-semibold text-text-primary">
        {t('flowerWorkbench.dye.summary', { color: t(`flowerWorkbench.dye.colors.${target}`), count: recipes.length })}
      </h3>
      <div className="grid items-start gap-3 @[1080px]:grid-cols-2">
        {recipes.map(recipe => (
          <RecipeCard key={recipe.a + recipe.b} recipe={recipe} onDetail={onDetail} />
        ))}
      </div>
    </>
  );
}

function FlowerPicker({ onPick }: { onPick: ChooseFlower }) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const matches = dyeFlowers.filter(({ family, color }) => matchesHandbookQuery(
    query, getFlowerDisplayName(family, color), getFlowerIconName(family, color), getFamilyName(family), flowerPinyin[family],
  ));
  return (
    <div className="space-y-2">
      <SearchInput value={query} onChange={setQuery} placeholder={t('flowerWorkbench.dye.search')}
        aria-label={t('flowerWorkbench.dye.search')} />
      <div className="grid max-h-64 gap-1 overflow-y-auto @[500px]:grid-cols-2 @[780px]:grid-cols-3 @[1080px]:grid-cols-4">
        {matches.map(flower => <FlowerRow key={flower.sourceId} flower={flower} onClick={onPick} />)}
        {!matches.length && <p className="p-2 text-body text-text-muted">{t('flowerWorkbench.dye.noFlowers')}</p>}
      </div>
    </div>
  );
}

type Pair = [DyeFlower | undefined, DyeFlower | undefined];

function ByFlower({ pair, setPair, onDetail }: { pair: Pair; setPair: (next: Pair) => void; onDetail: ChooseFlower }) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState<number | null>(pair[0] || pair[1] ? null : 0);
  const [first, second] = pair.filter((flower): flower is DyeFlower => !!flower);
  const recipes = first ? getDyeResultsByFlowers(first.sourceId, second?.sourceId) : [];
  function change(index: number, flower?: DyeFlower) {
    setPair(index === 0 ? [flower, pair[1]] : [pair[0], flower]);
    setEditing(flower ? null : index);
  }
  return (
    <>
      <div className="mp-surface space-y-3 p-4">
        <div className="grid items-center gap-3 @[560px]:grid-cols-[1fr_auto_1fr]">
          {pair.map((flower, index) => (
            <div key={index} className="min-w-0 self-stretch rounded-lg bg-bg-secondary p-2">
              <div className="flex items-center gap-2">
                <button type="button" className="mp-dex-chip sm" aria-expanded={editing === index}
                  aria-pressed={editing === index} onClick={() => setEditing(editing === index ? null : index)}>
                  {t('flowerWorkbench.dye.slot', { number: index + 1 })}
                  <ChevronDown className="size-4" />
                </button>
                {flower && <button type="button" className="mp-btn mp-btn-sm mp-btn-ghost ml-auto"
                  aria-label={t('flowerWorkbench.dye.clear', { number: index + 1 })} onClick={() => change(index)}>
                  <X className="size-4" />
                </button>}
              </div>
              {flower && <FlowerRow flower={flower} onClick={onDetail} />}
            </div>
          ))}
          <button type="button" disabled={!first} className="mp-btn mp-btn-ghost row-start-2 justify-self-center @[560px]:col-start-2 @[560px]:row-start-1"
            aria-label={t('flowerWorkbench.dye.swap')} onClick={() => { setPair([pair[1], pair[0]]); setEditing(null); }}>
            <ArrowLeftRight className="size-4" />
          </button>
        </div>
        {editing !== null && <FlowerPicker key={editing} onPick={flower => change(editing, flower)} />}
      </div>
      {first && <div aria-live="polite" className="space-y-3">
        <h3 className="text-heading font-semibold text-text-primary">
          {t(recipes.length ? 'flowerWorkbench.dye.results' : 'flowerWorkbench.dye.noRecipes')}
        </h3>
        <div className="grid gap-3 @[520px]:grid-cols-2 @[820px]:grid-cols-3">
          {recipes.map(({ a, b, result }) => {
            // Show the inputs in slot order, including when only one slot is filled.
            const inOrder = (!pair[0] || pair[0].colors.includes(a)) && (!pair[1] || pair[1].colors.includes(b));
            return (
              <div className="mp-surface p-4" key={a + b}>
                <Formula recipe={inOrder ? { a, b, result } : { a: b, b: a, result }} />
              </div>
            );
          })}
        </div>
      </div>}
    </>
  );
}

export function FlowerHairDye({ initialFlower, onDetail }: { initialFlower?: string; onDetail: ChooseFlower }) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<'matrix' | 'target' | 'flowers'>(initialFlower ? 'flowers' : 'matrix');
  const [target, setTarget] = useState<DyeColor>('white');
  const [pair, setPair] = useState<Pair>(() => [dyeFlowers.find(f => f.sourceId === initialFlower), undefined]);
  return (
    <div className="@container space-y-4">
      <div className="mp-surface flex flex-wrap items-center gap-x-5 gap-y-3 p-4">
        <Segmented value={mode} onChange={setMode} ariaLabel={t('flowerWorkbench.dye.title')} className="max-w-full flex-wrap"
          options={[
            { value: 'matrix', label: t('flowerWorkbench.dye.matrix') },
            { value: 'target', label: t('flowerWorkbench.dye.byTarget') },
            { value: 'flowers', label: t('flowerWorkbench.dye.byFlower') },
          ]} />
        <p className="min-w-0 flex-1 basis-72 text-body text-text-secondary">
          {t(mode === 'matrix' ? 'flowerWorkbench.dye.chartHint' : 'flowerWorkbench.dye.hint')}
        </p>
      </div>
      {mode === 'matrix' && <FlowerDyeMatrix renderRecipe={recipe => <RecipeCard recipe={recipe} onDetail={onDetail} />} />}
      {mode === 'target' && <ByColor target={target} onChange={setTarget} onDetail={onDetail} />}
      {mode === 'flowers' && <ByFlower pair={pair} setPair={setPair} onDetail={onDetail} />}
      <p className="text-caption text-text-muted">{t('flowerWorkbench.dye.source')}</p>
    </div>
  );
}
