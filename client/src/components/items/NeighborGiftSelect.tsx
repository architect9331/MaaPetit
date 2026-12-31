import { useTranslation } from 'react-i18next';
import { uiLanguage } from '@/i18n';
import { handbookName } from '@/catalog/gameNames';
import { neighbors } from '@/catalog/handbookNeighbors';
import { GIFT_REACTIONS, type GiftCount, type GiftReaction, type NeighborGiftFilter } from '@/catalog/neighborGifts';
import { SelectDropdown } from '@/components/ui/SelectDropdown';

const ANY = 'any';

/**
 * 花、生物图鉴筛选行里的「友邻」：选一位友邻，只看对方有送礼反应的物品；对方有不止一种反应时，
 * 旁边再出一个「送礼反应」。数字是整本图鉴里符合这一项的数量，没有反应的友邻不列。
 */
export function NeighborGiftSelect({
  value,
  counts,
  onChange,
  triggerClassName = 'mp-control-sm',
}: {
  value: NeighborGiftFilter;
  counts: ReadonlyMap<string, GiftCount>;
  onChange: (next: NeighborGiftFilter) => void;
  /** 和同一行其他下拉的样式一致 */
  triggerClassName?: string;
}) {
  const { t, i18n } = useTranslation();
  const language = uiLanguage(i18n.resolvedLanguage ?? i18n.language);
  const anyLabel = t('handbook.labels.any');
  const selected = value.neighbor ? counts.get(value.neighbor) : undefined;
  const reactions = GIFT_REACTIONS.filter((reaction) => (selected?.byReaction[reaction] ?? 0) > 0);
  return (
    <>
      <SelectDropdown
        ariaLabel={t('handbook.neighborFilter')}
        value={value.neighbor ?? ANY}
        onChange={(id) => onChange({ neighbor: id === ANY ? null : id, reactions: [] })}
        align="start"
        minMenuWidth={150}
        triggerClassName={triggerClassName}
        options={[
          { value: ANY, label: `${t('handbook.neighborFilter')}：${anyLabel}` },
          ...neighbors
            .filter(({ id }) => (counts.get(id)?.any ?? 0) > 0)
            .map(({ id, names }) => ({ value: id, label: `${handbookName(names, language)} (${counts.get(id)!.any})` })),
        ]}
      />
      {reactions.length > 1 && (
        <SelectDropdown
          ariaLabel={t('handbook.neighborReaction')}
          value={value.reactions[0] ?? ANY}
          onChange={(id) => onChange({ ...value, reactions: id === ANY ? [] : [id as GiftReaction] })}
          align="start"
          minMenuWidth={132}
          triggerClassName={triggerClassName}
          options={[
            { value: ANY, label: `${t('handbook.neighborReaction')}：${anyLabel}` },
            ...reactions.map((reaction) => ({
              value: reaction,
              label: `${t(`handbook.${reaction}`)} (${selected!.byReaction[reaction]})`,
            })),
          ]}
        />
      )}
    </>
  );
}
