import { ChevronDown } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { getFlowerDisplayName } from '@/catalog/flowerLabels';
import { getFlowersByDyeColor, type DyeColor, type DyeFlower } from '@/catalog/dyeLookup';
import { DyeFlowerIcon } from './DyeFlowerIcon';
import { DyeSwatch } from './DyeSwatch';
import { useDyeDisclosure } from './useDyeDisclosure';

export type ChooseFlower = (flower: DyeFlower) => void;

export function FlowerRow({ flower, onClick, tile }: { flower: DyeFlower; onClick: ChooseFlower; tile?: boolean }) {
  const { t } = useTranslation();
  const { family, color, colors, price, cost } = flower;
  return (
    <button type="button" onClick={() => onClick(flower)}
      className={`flex w-full min-w-0 items-center gap-2 p-2 text-left hover:bg-bg-hover transition-colors ${tile ? 'rounded-lg bg-bg-secondary' : 'rounded-md'}`}>
      <DyeFlowerIcon flower={flower} />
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

interface Props {
  color: DyeColor;
  onDetail: ChooseFlower;
  original?: boolean;
}

export function DyeFlowerList({ color, onDetail, original = false }: Props) {
  const { t } = useTranslation();
  const { id, expanded, setExpanded, renderPanel } = useDyeDisclosure();
  const flowers = getFlowersByDyeColor(color, original ? 'singleFirst' : 'cost');
  const preview = original ? 4 : 3;
  const more = flowers.length > preview;

  const button = more && (
    <button type="button" aria-expanded={expanded} aria-controls={id} onClick={() => setExpanded(!expanded)}
      className={`mp-dye-expand flex items-center justify-center gap-1 rounded-md text-body text-accent hover:bg-bg-hover ${
        original ? 'ml-auto px-2 py-1' : 'w-full py-1.5'
      }`}>
      {expanded ? t('flowerWorkbench.dye.collapse') : t('flowerWorkbench.dye.showAll', { count: flowers.length })}
      <ChevronDown className="size-4" />
    </button>
  );

  function rows(items: DyeFlower[]) {
    return items.map(flower => <FlowerRow key={flower.sourceId} flower={flower} onClick={onDetail} tile={original} />);
  }

  const grid = original ? 'grid gap-2 @[490px]:grid-cols-2 @[940px]:grid-cols-4' : '';
  const list = (
    <div>
      <div className={grid}>{rows(flowers.slice(0, preview))}</div>
      {more && renderPanel(() => (
        <div className={original ? `${grid} pt-2` : ''}>{rows(flowers.slice(preview))}</div>
      ))}
    </div>
  );

  if (original) return (
    <section className="mp-surface space-y-2 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="inline-flex items-center gap-2 text-heading font-semibold text-text-primary">
          {t('flowerWorkbench.dye.original')} <DyeSwatch color={color} />
        </h3>
        <span className="text-caption text-text-secondary">{t('flowerWorkbench.dye.originalHint')}</span>
        {button}
      </div>
      {list}
    </section>
  );

  return (
    <div className="min-w-0 rounded-lg bg-bg-secondary p-2">
      <div className="flex flex-wrap items-center gap-2 px-2 py-1 text-body font-medium text-text-secondary">
        <DyeSwatch color={color} />
        <span className="text-caption text-text-muted">{t('flowerWorkbench.dye.pickOne')}</span>
      </div>
      {list}
      {button}
    </div>
  );
}
