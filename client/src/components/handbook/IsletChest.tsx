/**
 * 星屿的丰饶宝箱：每座岛只能开一次，由玩家自己标开过没有。
 * 和「去过」分开记，去过的岛不一定开过箱。
 */
import { Check } from 'lucide-react';
import clsx from 'clsx';
import { useTranslation } from 'react-i18next';

export interface ChestMark {
  opened: boolean;
  onToggle: () => void;
  /** 丰饶宝箱内含的创想卡；该岛宝箱不含创想卡时为 null */
  card?: string | null;
}

/** 详情里的一行：名称、内含创想卡与标记按钮 */
export function IsletChestRow({ opened, onToggle, card }: ChestMark) {
  const { t } = useTranslation();
  return (
    <div className="flex items-center justify-between gap-2" data-islet-chest={opened ? 'opened' : 'unopened'}>
      <div className="min-w-0 flex flex-col gap-0.5">
        <span className="text-xs font-semibold text-text-secondary">{t('handbook.chest.name')}</span>
        {card !== undefined && (
          <span
            className={clsx(
              'text-xs truncate',
              card ? 'font-medium text-text-primary' : 'text-text-muted',
            )}
            data-islet-chest-card={card ?? ''}
            title={card ? t('handbook.chest.card', { name: card }) : t('handbook.chest.noCard')}
          >
            {card ? t('handbook.chest.card', { name: card }) : t('handbook.chest.noCard')}
          </span>
        )}
      </div>
      <button
        type="button"
        aria-pressed={opened}
        onClick={onToggle}
        className={clsx('mp-btn mp-btn-sm shrink-0', opened && '!border-success/45 !bg-success/12 !text-success font-semibold')}
      >
        {opened && <Check className="w-3.5 h-3.5 shrink-0" />}
        <span>{t(opened ? 'handbook.chest.opened' : 'handbook.chest.mark')}</span>
      </button>
    </div>
  );
}

/** 卡片上的小标签，只在开过箱时出现 */
export function IsletChestBadge() {
  const { t } = useTranslation();
  return (
    <span className="mp-badge shrink-0 bg-success/15 text-success font-semibold" data-islet-chest-badge>
      {t('handbook.chest.opened')}
    </span>
  );
}

/** 「没开过箱的」筛选开关 */
export function IsletChestFilter({ active, onToggle }: { active: boolean; onToggle: () => void }) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      aria-pressed={active}
      data-islet-chest-filter
      onClick={onToggle}
      className={clsx('mp-btn mp-btn-sm', active && 'mp-btn-selected')}
    >
      {t('handbook.chest.unopenedOnly')}
    </button>
  );
}
