/**
 * 购物提醒: when somebody is to look who sells a thing of the shopping list, and to tell the player. `flows/shoppingReminders.ts` does it, once
 * for each of them; it stays here afterwards, for the player to see that it did.
 */
import { keptName, normalizeShoppingName } from './shoppingNames';

export interface ShoppingReminder {
  id: string;
  itemName: string;
  remindAt: number;
  /** When it went out */
  sentAt?: number;
  /** Nobody knows whether it arrived. It does not go out again, for it may have */
  unconfirmed?: true;
  /** The message it went out with, as long as that has no answer */
  pendingRequestId?: string;
}

export const MAX_REMINDERS = 100;
/** So many go into one message */
export const MAX_ITEMS_PER_REMINDER = 10;

export function readReminder(stored: unknown): ShoppingReminder | null {
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return null;
  const raw = stored as Record<string, unknown>;
  if (typeof raw.id !== 'string' || typeof raw.itemName !== 'string') return null;
  const itemName = keptName(raw.itemName);
  const remindAt = Number(raw.remindAt);
  if (!raw.id || !itemName || !Number.isFinite(remindAt) || remindAt <= 0) return null;
  const reminder: ShoppingReminder = { id: raw.id.slice(0, 96), itemName, remindAt };
  if (Number.isFinite(Number(raw.sentAt)) && Number(raw.sentAt) > 0) reminder.sentAt = Number(raw.sentAt);
  if (reminder.sentAt && raw.unconfirmed === true) {
    reminder.unconfirmed = true;
    if (typeof raw.pendingRequestId === 'string' && raw.pendingRequestId.length <= 64) reminder.pendingRequestId = raw.pendingRequestId;
  }
  return reminder;
}

/** One for each id, and no more than there can be */
export function eachReminderOnce(reminders: readonly ShoppingReminder[]): ShoppingReminder[] {
  return reminders.filter(({ id }, i) => reminders.findIndex((other) => other.id === id) === i).slice(0, MAX_REMINDERS);
}

/** Why a new one cannot be added; null when it can */
export function refusedReminder(reminders: readonly ShoppingReminder[], itemName: string, remindAt: number): 'duplicate' | 'invalid' | 'limit' | null {
  const key = normalizeShoppingName(itemName);
  if (!key || !Number.isFinite(remindAt) || remindAt <= 0) return 'invalid';
  if (reminders.some((reminder) => normalizeShoppingName(reminder.itemName) === key && reminder.remindAt === remindAt)) return 'duplicate';
  return reminders.length >= MAX_REMINDERS ? 'limit' : null;
}

/** Which time to propose: nine in the morning, on the first day from tomorrow that has none for this thing yet */
export function proposedReminderTime(reminders: readonly ShoppingReminder[], itemName: string, now = Date.now()): number {
  const date = new Date(now);
  date.setHours(9, 0, 0, 0);
  do date.setDate(date.getDate() + 1);
  while (reminders.some((reminder) => reminder.itemName === itemName && reminder.remindAt === date.getTime()));
  return date.getTime();
}

const ofItem = (itemName: string) => ({ itemName: name }: ShoppingReminder) => normalizeShoppingName(name) === normalizeShoppingName(itemName);

export const withoutItem = (reminders: readonly ShoppingReminder[], itemName: string) => reminders.filter((reminder) => !ofItem(itemName)(reminder));

/** Whether the player still waits for one of this thing: it has not gone out yet, or nobody knows whether it arrived */
export const awaitsReminder = (reminders: readonly ShoppingReminder[], itemName: string) =>
  reminders.filter(ofItem(itemName)).some(({ sentAt, unconfirmed }) => !sentAt || unconfirmed);

/** Which ones are due, the longest waiting first, as many as go into one message */
export function dueReminders(reminders: readonly ShoppingReminder[], now: number): ShoppingReminder[] {
  return reminders.filter(({ sentAt, remindAt }) => !sentAt && remindAt <= now)
    .sort((left, right) => left.remindAt - right.remindAt)
    .slice(0, MAX_ITEMS_PER_REMINDER);
}

/** Those that are the same still, and have not gone out */
export const stillDue = (due: readonly ShoppingReminder[], now: readonly ShoppingReminder[]): ShoppingReminder[] =>
  due.filter((before) => now.some((reminder) => reminder.id === before.id && reminder.itemName === before.itemName && reminder.remindAt === before.remindAt && !reminder.sentAt));

/** With a note that these went out with this message; null when the player has changed one of them meanwhile */
export function markedSent(reminders: readonly ShoppingReminder[], due: readonly ShoppingReminder[], requestId: string, now: number): ShoppingReminder[] | null {
  if (stillDue(due, reminders).length !== due.length) return null;
  const ids = new Set(due.map(({ id }) => id));
  return reminders.map((reminder) => (ids.has(reminder.id) ? { ...reminder, sentAt: now, unconfirmed: true as const, pendingRequestId: requestId } : reminder));
}

/** With what became of that message: taken, or refused, and then they are due again */
export function settledReminders(reminders: readonly ShoppingReminder[], requestId: string, taken: boolean): ShoppingReminder[] {
  return reminders.map((reminder) => (reminder.pendingRequestId === requestId
    ? { ...reminder, sentAt: taken ? reminder.sentAt : undefined, unconfirmed: undefined, pendingRequestId: undefined } : reminder));
}
