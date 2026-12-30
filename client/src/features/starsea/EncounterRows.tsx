import { Moon, Sun } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { HandbookItemIcon } from '@/components/items/HandbookItemIcon';
import { handbookName } from '@/catalog/gameNames';
import type { Creature } from '@/catalog/handbookCreatures';
import { comparePeriods, periods, tierNames, type TierReference } from '@/catalog/isletResources';

interface Props {
  animal: Creature;
  tiers?: TierReference[];
  locale: string;
  onCreature?: (id: string) => void;
}

export function EncounterRow({ animal, tiers, locale, onCreature }: Props) {
  const { t } = useTranslation();
  const name = handbookName(animal.names, locale);
  const series = tiers?.map((tier) => comparePeriods(tier, animal));
  const tierLabels = tierNames(t, series?.length);
  return (
    <div className="mp-encounter">
      <button type="button" className="inline-flex items-center gap-1 hover:underline" disabled={!onCreature}
        aria-label={name} data-mp-tooltip={name} onClick={() => onCreature?.(animal.id)}>
        <HandbookItemIcon name={animal.names['zh-CN']} size={34} className="!bg-transparent !p-0 !text-inherit" />
        {name}
      </button>
      {series && periods.map((period) => {
        const Icon = period === 'day' ? Sun : Moon;
        const best = series.some((item) => item.preferred === period);
        return (
          <div key={period} className="mp-encounter-period" data-best={best}>
            <Icon size={15} aria-label={t(`handbook.plan.${period}`)} />
            <div className="mp-encounter-series" data-tiers={series.length}>
              {series.map(({ labels, preferred, weights }, index) => {
                const weight = weights?.[period];
                const hint = weight && labels[period] !== '?' ? [
                  tierLabels[index], t(`handbook.plan.${period}`),
                  t('handbook.plan.weight', { value: weight.value, total: weight.total }),
                  t('handbook.plan.pool', { id: weight.pool }),
                ].join(' · ') : undefined;
                return (
                  <span key={index} data-best={preferred === period}
                    data-mp-tooltip={hint}>
                    {labels[period]}
                  </span>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}
