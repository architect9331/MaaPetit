/** 购物提醒: when the time has come, looks who sells these things in 格连商店 today, and tells the player, with a few star codes to go to */
import { isGametaSource, type AggregatorSource } from '@/catalog/aggregatorSource';
import { aggregatorWindowKey, getItemStarCode, isStillOpen, type AggregatorItem, type AggregatorListData } from '@/catalog/listing';
import { normalizeAlertStarCode } from '@/catalog/starCode';
import i18n from '@/i18n';
import { dueReminders, stillDue, type ShoppingReminder } from '@/records/shoppingList';
import { markRemindersSent, readShoppingReminders } from '@/records/shoppingList/store';
import { aggregatorFetch } from '@/services/aggregatorService';
import { nameList } from '@/utils/uiText';
import { createDelivery, useSubscriptionCheck, type SubscriptionCheck } from './subscriptionChecks';

type Names = typeof import('@/catalog/itemNames');
const MAX_STAR_CODES = 5;

const delivery = createDelivery();

const reminders: SubscriptionCheck<readonly ShoppingReminder[]> = {
  kind: 'shopping',
  intervalMs: 30_000,
  due(now) {
    if (!delivery.settle()) return;
    const due = dueReminders(readShoppingReminders(), now);
    if (due.length) return due;
  },
  async run(due, { source, current, requestId, submit }) {
    // The names of all things in every language are large, and nearly always there is nothing due
    const names = await import('@/catalog/itemNames');
    const found: { reminder: ShoppingReminder; text: string }[] = [];
    for (const reminder of due) {
      if (!current()) return 'retry';
      try {
        found.push({ reminder, text: textOf(reminder.itemName, await sellersToday(reminder.itemName, source, current, names), names) });
      } catch {
        // The others go out all the same
      }
    }
    const rest = found.length < due.length ? 'retry' : 'done';
    // It took a while: the player may have taken one away
    const wanted = new Set(current() ? stillDue(found.map(({ reminder }) => reminder), readShoppingReminders()) : []);
    const ready = found.filter(({ reminder }) => wanted.has(reminder));
    if (!ready.length) return rest;
    const delivered = await delivery.send(current, () => markRemindersSent([...wanted], requestId, Date.now()),
      () => submit(i18n.t('aggregator.subscriptions.notificationTitle'), ready.map(({ text }) => text).join('\n\n')));
    return delivered ? rest : 'retry';
  },
};

/** Who has it in his shop today. Throws when nobody can say: without an answer it would read as if nobody had it */
async function sellersToday(itemName: string, source: AggregatorSource, current: () => boolean, names: Names): Promise<readonly AggregatorItem[]> {
  const abroad = isGametaSource(source);
  const response = await aggregatorFetch<AggregatorListData>({
    endpoint: 'shop_items',
    search: abroad ? names.expandLocalizedSearch(itemName, i18n.language) : names.resolvePrimaryChineseSearch(itemName, i18n.language) || itemName,
    page: 1,
    limit: 50,
    ...(abroad ? { source } : {}),
  });
  if (!current() || response.stale || response.windowKey !== aggregatorWindowKey('shop_items', Date.now(), source)) throw new Error('Shop item data is stale');
  return response.data.items ?? [];
}

/** What the message says of one thing */
function textOf(itemName: string, listings: readonly AggregatorItem[], names: Names): string {
  const selling = listings.filter((listing) => isStillOpen(listing) && names.namesItem(String(listing.item_name ?? ''), itemName, i18n.language));
  const codes = [...new Set(selling.map((listing) => normalizeAlertStarCode(getItemStarCode(listing))).filter(Boolean))].slice(0, MAX_STAR_CODES);
  const said = !selling.length ? i18n.t('aggregator.subscriptions.notificationNoListings')
    : !codes.length ? i18n.t('aggregator.subscriptions.notificationNoStarCodes')
      : `${i18n.t('aggregator.subscriptions.notificationStarCodes')}：${nameList(codes)}`;
  return `${names.gameItemName(itemName, i18n.language)}\n${said}`;
}

/** Goes on for as long as the client is open, whichever page it shows */
export const useShoppingReminderChecks = (): void => useSubscriptionCheck(reminders);
