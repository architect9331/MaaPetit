import { DateTimePicker } from '@/components/ui/DateTimePicker';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Bell, Settings } from 'lucide-react';
import { toast } from 'sonner';
import {
  addAggregatorItemSubscription,
  defaultAggregatorReminderTime,
  MAX_ITEM_SUBSCRIPTIONS,
  toDateTimeLocalValue,
  type AggregatorItemSubscription,
} from '@/aggregator/aggregatorItemSubscriptions';
import { AggregatorDialog, primaryClass } from './AggregatorDialog';
import { CatalogItemNameInput } from './CatalogItemNameInput';
import { Button } from '../ui/Button';
import type { AggregatorSource } from '@/types/config';

export function ShoppingReminderDialog({ name, displayName, source, subscriptions, onChange, onClose,
  notificationConfigured, onOpenNotificationSettings }: {
  name: string;
  displayName: string;
  source: AggregatorSource;
  subscriptions: AggregatorItemSubscription[];
  onChange: (next: AggregatorItemSubscription[]) => boolean;
  onClose: () => void;
  notificationConfigured: boolean;
  onOpenNotificationSettings: () => void;
}) {
  const { t } = useTranslation();
  const [itemName, setItemName] = useState(name);
  const [remindAt, setRemindAt] = useState(() => toDateTimeLocalValue(defaultAggregatorReminderTime()));
  const addItem = (event: FormEvent) => {
    event.preventDefault();
    const timestamp = new Date(remindAt).getTime();
    if (!itemName.trim()) {
      toast.info(t('aggregator.subscriptions.nameRequired'));
      return;
    }
    if (!Number.isFinite(timestamp) || timestamp <= Date.now()) {
      toast.info(t('aggregator.subscriptions.timeMustBeFuture'));
      return;
    }
    const result = addAggregatorItemSubscription(subscriptions, itemName, timestamp);
    if (result.status === 'duplicate') {
      toast.info(t('aggregator.subscriptions.duplicate'));
      return;
    }
    if (result.status === 'limit') {
      toast.info(t('aggregator.subscriptions.limit', { count: MAX_ITEM_SUBSCRIPTIONS }));
      return;
    }
    if (result.status !== 'added') {
      toast.info(t('aggregator.subscriptions.invalid'));
      return;
    }
    if (!onChange(result.subscriptions)) {
      toast.error(t('aggregator.subscriptions.saveFailed'));
      return;
    }
    toast.success(t('aggregator.subscriptions.added'));
    onClose();
  };

  return <AggregatorDialog width={380} title={t('aggregator.subscriptions.add')} onClose={onClose}>
    <form onSubmit={addItem} className="flex flex-col gap-4">
      {name ? <h3 className="font-semibold break-words">{displayName}</h3> :
        <div className="flex flex-col gap-1.5 text-xs font-medium text-text-secondary">
          <span>{t('aggregator.subscriptions.itemName')}</span>
          <CatalogItemNameInput value={itemName} onChange={setItemName} maxLength={64}
            ariaLabel={t('aggregator.subscriptions.itemName')} placeholder={t('aggregator.subscriptions.itemPlaceholder')}
            source={source} />
        </div>}
      {!notificationConfigured && <div role="status">
        <p className="text-xs text-warning">{t('aggregator.subscriptions.notificationSetupNotice')}</p>
        <Button size="sm" icon={<Settings size={14} />} onClick={onOpenNotificationSettings}>
          {t('aggregator.subscriptions.openNotificationSettings')}
        </Button>
      </div>}
      <div className="flex min-w-0 flex-col gap-1.5 text-xs font-medium text-text-secondary">
        <span>{t('aggregator.subscriptions.remindAt')}</span>
        <DateTimePicker reminder value={remindAt} onChange={setRemindAt}
          label={t('aggregator.subscriptions.remindAt')} className="w-full" />
      </div>
      <button type="submit" className={primaryClass}><Bell className="w-3.5 h-3.5" />{t('aggregator.subscriptions.add')}</button>
    </form>
  </AggregatorDialog>;
}
