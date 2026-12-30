/**
 * 「高级筛选」里的「友邻」一行（料理、家具、服饰）：选一位友邻，只看对方有送礼反应的；再按最喜爱、喜欢、
 * 不喜欢细分（可多选）。数字是整本图鉴里符合这一项的数量，和其他筛选项一样。
 */
import clsx from 'clsx';
import { useTranslation } from 'react-i18next';
import { uiLanguage } from '@/i18n';
import { handbookName } from '@/catalog/gameNames';
import { neighbors } from '@/catalog/handbookNeighbors';
import { GIFT_REACTIONS, type GiftCount, type NeighborGiftFilter } from '@/catalog/neighborGifts';
import { MultiChipGroup } from '@/components/ui/MultiChipGroup';

export function NeighborGiftFilterRow({
  value,
  counts,
  onChange,
}: {
  value: NeighborGiftFilter;
  /** 每位友邻、每种反应各有几件，见 countGifts */
  counts: ReadonlyMap<string, GiftCount>;
  onChange: (next: NeighborGiftFilter) => void;
}) {
  const { t, i18n } = useTranslation();
  const language = uiLanguage(i18n.resolvedLanguage ?? i18n.language);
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
          allLabel={t('cookingWorkbench.all')}
          options={GIFT_REACTIONS.map((id) => ({ id, count: selected.byReaction[id] }))}
          selected={value.reactions}
          label={(id) => t(`handbook.${id}`)}
          onChange={(reactions) => onChange({ ...value, reactions })}
        />
      )}
    </>
  );
}
