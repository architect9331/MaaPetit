import { DateTimePicker } from '@/components/ui/DateTimePicker';
import { useTranslation } from 'react-i18next';
import { Bell, Plus } from 'lucide-react';
import { toast } from 'sonner';
import {
  addAggregatorItemSubscription,
  defaultAggregatorReminderTime,
  MAX_ITEM_SUBSCRIPTIONS,
  toDateTimeLocalValue,
  type AggregatorItemSubscription,
} from '@/aggregator/aggregatorItemSubscriptions';

export function ShoppingReminderPicker({ itemName, displayName, subscriptions, onChange, additional = false }: {
  itemName: string;
  displayName: string;
  subscriptions: AggregatorItemSubscription[];
  onChange: (next: AggregatorItemSubscription[]) => boolean;
  additional?: boolean;
}) {
  const { t } = useTranslation();
  const addItem = (value: string) => {
    const timestamp = new Date(value).getTime();
    if (!Number.isFinite(timestamp) || timestamp <= Date.now()) {
      toast.info(t('aggregator.subscriptions.timeMustBeFuture'));
      return false;
    }
    const result = addAggregatorItemSubscription(subscriptions, itemName, timestamp);
    if (result.status === 'duplicate') {
      toast.info(t('aggregator.subscriptions.duplicate'));
      return false;
    }
    if (result.status === 'limit') {
      toast.info(t('aggregator.subscriptions.limit', { count: MAX_ITEM_SUBSCRIPTIONS }));
      return false;
    }
    if (result.status !== 'added') {
      toast.info(t('aggregator.subscriptions.invalid'));
      return false;
    }
    if (!onChange(result.subscriptions)) {
      toast.error(t('aggregator.subscriptions.saveFailed'));
      return false;
    }
    toast.success(t('aggregator.subscriptions.added'));
    return true;
  };
  const add = t('aggregator.subscriptions.add');
  const initial = new Date(defaultAggregatorReminderTime());
  while (subscriptions.some(entry => entry.itemName === itemName && entry.remindAt === initial.getTime())) {
    initial.setDate(initial.getDate() + 1);
  }
  return <DateTimePicker reminder value={toDateTimeLocalValue(initial.getTime())} onChange={addItem}
    label={add + ' ' + displayName} tooltip={add} disabled={!itemName.trim()}
    triggerIcon={additional ? <Plus size={16} /> : <Bell size={16} />} />;
}
