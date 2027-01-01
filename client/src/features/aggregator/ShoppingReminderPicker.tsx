import { DateTimePicker } from '@/components/ui/DateTimePicker';
import { useTranslation } from 'react-i18next';
import { Bell, Plus } from 'lucide-react';
import { toast } from 'sonner';
import { MAX_REMINDERS, proposedReminderTime, type ShoppingReminder } from '@/records/shoppingList';
import { addShoppingReminder } from '@/records/shoppingList/store';

/** What the picker takes for a time: 2026-12-27T09:00, by the clock of the computer */
function toDateTimeLocalValue(timestamp: number): string {
  const date = new Date(timestamp - new Date(timestamp).getTimezoneOffset() * 60_000);
  return date.toISOString().slice(0, 16);
}

export function ShoppingReminderPicker({ itemName, displayName, reminders, onAdded, additional = false }: {
  itemName: string;
  displayName: string;
  reminders: readonly ShoppingReminder[];
  onAdded: () => void;
  additional?: boolean;
}) {
  const { t } = useTranslation();
  const addItem = (value: string) => {
    const timestamp = new Date(value).getTime();
    if (!Number.isFinite(timestamp) || timestamp <= Date.now()) {
      toast.info(t('aggregator.subscriptions.timeMustBeFuture'));
      return false;
    }
    const result = addShoppingReminder(itemName, timestamp);
    if (result === 'unsaved') toast.error(t('aggregator.subscriptions.saveFailed'));
    else if (result !== 'added') toast.info(t(`aggregator.subscriptions.${result}`, { count: MAX_REMINDERS }));
    if (result !== 'added') return false;
    onAdded();
    toast.success(t('aggregator.subscriptions.added'));
    return true;
  };
  const add = t('aggregator.subscriptions.add');
  return <DateTimePicker reminder value={toDateTimeLocalValue(proposedReminderTime(reminders, itemName))} onChange={addItem}
    label={add + ' ' + displayName} tooltip={add} disabled={!itemName.trim()}
    triggerIcon={additional ? <Plus size={16} /> : <Bell size={16} />} />;
}
