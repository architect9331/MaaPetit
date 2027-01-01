/** Small things a page says in the player's language */
import i18n, { uiLanguage } from '@/i18n';

/** When something was, short: 「12/25 18:30」. 「-」 when nobody knows */
export function timeText(at: string | number | null | undefined): string {
  return at ? new Date(at).toLocaleString(uiLanguage(), { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }) : '-';
}

/** How many there are. 「?」 when nobody knows, which is not none, as in 「×?」 of the backpack. A dash would be read as 一 */
export const countText = (count: number | null): string => (count === null ? '?' : String(count));

/** Names one after the other: 「小麦、番茄」 */
export const nameList = (names: readonly string[]): string => names.join(i18n.t('handbook.living.shops.separator'));
