import clsx from 'clsx';
import type { TFunction } from 'i18next';
import { craftProfit } from '@/catalog/craftProfit';
import { CRAFT_WAY, GLENN_WAY, livingLabel, livingWays, UNKNOWN_WAY, type LivingCatalog, type LivingItem } from '@/catalog/livingCatalog';
import { signed } from '@/utils/signed';

/** 一种来源的叫法 */
export function livingWayLabel(way: string, language: string, t: TFunction): string {
  if (way === CRAFT_WAY) return t('handbook.living.craft');
  if (way === GLENN_WAY) return t('handbook.living.glenn');
  if (way === UNKNOWN_WAY) return t('handbook.living.unknown');
  return livingLabel(way, language);
}

/** 来源后面跟的价格（pieces 件一共多少）；没有就是空 */
function wayPrice(way: string, item: LivingItem, language: string, t: TFunction, pieces: number): string {
  if (way === GLENN_WAY) return t('handbook.coinsAmount', { price: (item.glenn ?? 0) * pieces });
  return item.price !== undefined && item.currency ? `${item.price * pieces} ${livingLabel(item.currency, language)}` : '';
}

/** 友邻版在哪买、卖多少；资料里没写的是「来源未知」 */
export const neighborWay = (item: LivingItem, t: TFunction): string => item.neighborPrice === undefined
  ? t('handbook.living.unknown')
  : `${t('handbook.living.wardrobe')} · ${t('handbook.living.neighborCoins', { price: item.neighborPrice })}`;

/** 详情里的「制作收益」；不能自己做的没有这一项 */
export function craftProfitText(item: LivingItem, t: TFunction): string | null {
  if (!item.craft) return null;
  const crafted = craftProfit(item);
  if (!crafted) return t('handbook.living.profitUnknown');
  const { sell, materials, starred } = crafted;
  return t(starred ? 'handbook.living.profitValueStars' : 'handbook.living.profitValue', { profit: signed(sell - materials), sell, materials });
}

/** 卡片上的一行「怎么获得」：第一种来源和价格，自己做的写收益（pieces 件一共多少）；还有别的来源时写另有几种 */
export function livingWaySummary(item: LivingItem, language: string, t: TFunction, pieces = 1): string {
  const [way, ...rest] = livingWays(item);
  const crafted = way === CRAFT_WAY ? craftProfit(item) : null;
  const text = crafted
    ? t('handbook.living.profitShort', { profit: signed((crafted.sell - crafted.materials) * pieces) })
    : [livingWayLabel(way, language, t), wayPrice(way, item, language, t, pieces)].filter(Boolean).join(' · ');
  return rest.length ? t('handbook.living.moreWays', { way: text, count: rest.length }) : text;
}

/** 放在哪、穿在哪，从图和名字看不出来的分类；其余的只在详情里写 */
const PLACES: ReadonlySet<string> = new Set(['壁挂装饰', '顶挂装饰', '悬挂植物', '水面装饰', 'handhelds', 'back-accessories']);

/** 写在名称旁边的分类，大多数物品没有 */
export function livingPlace(catalog: LivingCatalog, item: LivingItem, language: string): string | null {
  if (!PLACES.has(item.sub ?? item.kind)) return null;
  return livingLabel(item.sub ?? catalog.kindName(item.kind), language);
}

/** 开关按钮打开时的样子 */
export const pressed = (on: boolean) => on && 'border-[var(--mp-selected-border)] bg-[var(--mp-accent-soft)] text-accent';

/** 卡片上「想要」「自动制作」这样的开关按钮，`on` 是已经加上的样子 */
export const livingButton = (on: boolean) => clsx('relative z-10 mp-btn mp-btn-xs shrink-0', pressed(on));
