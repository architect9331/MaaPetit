import clsx from 'clsx';
import type { TFunction } from 'i18next';
import { craftProfit } from '@/utils/craftProfit';
import { CRAFT_WAY, GLENN_WAY, livingLabel, livingWays, UNKNOWN_WAY, type LivingItem } from '@/utils/livingCatalog';
import { signed } from '@/utils/signed';

/** 品质的底色：和游戏一样，普通灰、优质蓝、珍稀紫、特等和奇迹金 */
export function livingQualityClass(quality: number): string {
  if (quality >= 4) return 'mp-chip-gold';
  if (quality === 3) return 'mp-chip-purple';
  if (quality === 2) return 'mp-chip-blue';
  return 'border-border bg-bg-panel text-text-secondary';
}

/** 一种来源的叫法 */
export function livingWayLabel(way: string, language: string, t: TFunction): string {
  if (way === CRAFT_WAY) return t('handbook.living.craft');
  if (way === GLENN_WAY) return t('handbook.living.glenn');
  if (way === UNKNOWN_WAY) return t('handbook.living.unknown');
  return livingLabel(way, language);
}

/** 来源后面跟的钱：自己做的写收益，买的写价格（pieces 件一共多少）；没有就是空 */
function wayMoney(way: string, item: LivingItem, language: string, t: TFunction, pieces = 1): string {
  if (way === CRAFT_WAY) {
    const crafted = craftProfit(item);
    return crafted ? t('handbook.living.profitShort', { profit: signed((crafted.sell - crafted.materials) * pieces) }) : '';
  }
  if (way === GLENN_WAY) return t('handbook.coinsAmount', { price: (item.glenn ?? 0) * pieces });
  return item.price !== undefined && item.currency ? `${item.price * pieces} ${livingLabel(item.currency, language)}` : '';
}

/** 详情里的「制作收益」；不能自己做的没有这一项 */
export function craftProfitText(item: LivingItem, t: TFunction): string | null {
  if (!item.craft) return null;
  const crafted = craftProfit(item);
  if (!crafted) return t('handbook.living.profitUnknown');
  const { sell, materials, starred } = crafted;
  return t(starred ? 'handbook.living.profitValueStars' : 'handbook.living.profitValue', { profit: signed(sell - materials), sell, materials });
}

/** 卡片上的一行「怎么获得」：第一种来源和钱（pieces 件一共多少）；还有别的来源时加「等 N 种」 */
export function livingWaySummary(item: LivingItem, language: string, t: TFunction, pieces = 1): string {
  const [way, ...rest] = livingWays(item);
  const price = wayMoney(way, item, language, t, pieces);
  const text = [livingWayLabel(way, language, t), price].filter(Boolean).join(' · ');
  return rest.length ? t('handbook.living.moreWays', { way: text, count: rest.length }) : text;
}

/** 卡片上「想要」「自动制作」这样的开关按钮，`on` 是已经加上的样子。大小和旁边的「聚合站」按钮一样 */
export const livingButton = (on: boolean) => clsx(
  'relative z-10 inline-flex items-center gap-1 h-6 px-2 rounded-sm border text-xs font-semibold hover:brightness-95 transition-all whitespace-nowrap shrink-0',
  on
    ? 'border-[var(--mp-selected-border)] bg-[var(--mp-accent-soft)] text-accent'
    : 'border-border bg-bg-panel text-text-secondary',
);
