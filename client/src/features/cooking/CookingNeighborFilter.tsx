/**
 * 料理图鉴「高级筛选」里的「友邻」：选一位友邻，只看他有送礼反应的菜；再按最喜爱、喜欢、不喜欢细分（可多选）。
 * 数字是全部菜谱里符合这一项的数量，和其他筛选项一样。
 */
import { useMemo } from 'react';
import clsx from 'clsx';
import { useTranslation } from 'react-i18next';
import { uiLanguage } from '@/i18n';
import { handbookName } from '@/catalog/handbook';
import { neighbors } from '@/catalog/handbookNeighbors';
import { CUISINE_RECIPES } from '@/catalog/cuisineRecipes';
import { giftReactions } from '@/catalog/cookingNeighborGifts';
import { countGifts, GIFT_REACTIONS, type NeighborGiftFilter } from '@/catalog/neighborGifts';
import { MultiChipGroup } from './CookingRecipeStatus';

export function NeighborGiftFilterRow({
  value,
  onChange,
}: {
  value: NeighborGiftFilter;
  onChange: (next: NeighborGiftFilter) => void;
}) {
  const { t, i18n } = useTranslation();
  const language = uiLanguage(i18n.resolvedLanguage ?? i18n.language);
  // 每位友邻、每种反应各有几道菜；资料不随界面变，只算一次
  const counts = useMemo(
    () => countGifts(CUISINE_RECIPES, neighbors.map(({ id }) => id), giftReactions),
    [],
  );
  const listed = neighbors.filter((neighbor) => (counts.get(neighbor.id)?.any ?? 0) > 0);
  const selected = value.neighbor ? counts.get(value.neighbor) : undefined;
  const title = t('handbook.neighborFilter');
  return (
    <>
      <div className="flex flex-wrap items-center gap-1" role="group" aria-label={title} data-neighbor-filter>
        <span className="mr-1 font-semibold text-text-muted">{title}</span>
        <button
          type="button"
          onClick={() => onChange({ neighbor: null, reactions: [] })}
          className={clsx('mp-dex-chip sm', !value.neighbor && 'active')}
          aria-pressed={!value.neighbor}
        >
          {t('cookingWorkbench.all')}
        </button>
        {listed.map((neighbor) => {
          const active = value.neighbor === neighbor.id;
          return (
            <button
              key={neighbor.id}
              type="button"
              onClick={() => onChange(active ? { neighbor: null, reactions: [] } : { neighbor: neighbor.id, reactions: value.reactions })}
              className={clsx('mp-dex-chip sm', active && 'active')}
              aria-pressed={active}
              data-neighbor-option={neighbor.id}
            >
              <span>{handbookName(neighbor.names, language)}</span>
              <span className="tabular-nums opacity-75">{counts.get(neighbor.id)?.any ?? 0}</span>
            </button>
          );
        })}
      </div>
      {selected && (
        <MultiChipGroup
          title={t('handbook.neighborReaction')}
          options={GIFT_REACTIONS.map((id) => ({ id, count: selected.byReaction[id] }))}
          selected={value.reactions}
          label={(id) => t(`handbook.${id}`)}
          onChange={(reactions) => onChange({ ...value, reactions })}
        />
      )}
    </>
  );
}
