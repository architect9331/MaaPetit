import { useState } from 'react';
import { Bell, BellRing, Minus, Plus, ShoppingCart, Trash2, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { normalizeShoppingName, type ShoppingItem } from '@/aggregator/shoppingList';
import type { AggregatorSource } from '@/types/config';
import { SellerButton, useSellerCapacity, type CodeRenderer, type RandomVisitRenderer } from './SellerCodes';
import { toast } from 'sonner';
import { uiLanguage } from '@/i18n';
import { removeAggregatorItemSubscription, type AggregatorItemSubscription } from '@/aggregator/aggregatorItemSubscriptions';
import { Button } from '../ui/Button';
import { AggregatorItemVisual } from './AggregatorItemVisual';
import { resolveAggregatorItemIcons } from './aggregatorIcons';

export function QuantityControl({ item, onChange, allowRemoval = false }: {
  allowRemoval?: boolean;
  item: ShoppingItem;
  onChange: (quantity: number) => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<string>();
  const label = t('aggregator.quantity') + ' · ' + item.itemName;
  const removing = allowRemoval && item.quantity === 1;
  const minusLabel = removing ? t('aggregator.removeShoppingItem') : '− ' + label;
  return <div className="mp-segmented shrink-0">
    <Button size="sm" iconOnly icon={<Minus size={14} />} ariaLabel={minusLabel} tooltip={removing ? minusLabel : undefined}
      disabled={!allowRemoval && item.quantity <= 1} onClick={() => onChange(item.quantity - 1)} />
    <input aria-label={label} inputMode="numeric" value={draft ?? item.quantity}
      className="w-10 min-w-0 bg-transparent text-center tabular-nums text-body font-semibold text-accent"
      onFocus={e => e.currentTarget.select()}
      onChange={e => {
        const value = e.target.value;
        if (!/^\d*$/.test(value) || !Number.isSafeInteger(Number(value))) return;
        setDraft(value);
        if (Number(value) > 0) onChange(Number(value));
      }}
      onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}
      onBlur={() => {
        if (allowRemoval && draft && Number(draft) === 0) onChange(0);
        setDraft(undefined);
      }} />
    <Button size="sm" iconOnly icon={<Plus size={14} />} ariaLabel={'+ ' + label}
      onClick={() => onChange(item.quantity + 1)} />
  </div>;
}

export function ShoppingList({ items, nameOf, onQuantity, source, renderCode, renderPreview, renderRandomVisit, onReminder, reminders, onSaveReminders }: {
  items: ShoppingItem[];
  nameOf: (name: string) => string;
  onQuantity: (item: ShoppingItem, quantity: number) => void;
  source: AggregatorSource;
  renderCode: CodeRenderer;
  renderRandomVisit: RandomVisitRenderer;
  renderPreview: CodeRenderer;
  onReminder?: (name: string) => void;
  reminders: AggregatorItemSubscription[];
  onSaveReminders: (items: AggregatorItemSubscription[]) => boolean;
}) {
  const { t, i18n } = useTranslation();
  const { listRef, capacity } = useSellerCapacity();
  const rows = new Map<string, { item: ShoppingItem; alerts: AggregatorItemSubscription[] }>();
  for (const item of items) rows.set(normalizeShoppingName(item.itemName), { item, alerts: [] });
  // Reminders created separately or left after removing a product never increase the cart total.
  for (const alert of reminders) {
    const key = normalizeShoppingName(alert.itemName);
    const row = rows.get(key);
    if (row) row.alerts.push(alert);
    else rows.set(key, { item: { itemName: alert.itemName, quantity: 0 }, alerts: [alert] });
  }
  const time = new Intl.DateTimeFormat(uiLanguage(i18n.language), { dateStyle: 'medium', timeStyle: 'short' });
  const removeAlert = (id: string) => {
    if (onSaveReminders(removeAggregatorItemSubscription(reminders, id))) {
      toast.success(t('aggregator.subscriptions.removed'));
    } else {
      toast.error(t('aggregator.subscriptions.saveFailed'));
    }
  };
  return <div ref={listRef} className="@container">
    {!rows.size ? <p className="min-h-56 grid place-items-center text-center text-text-secondary">
      {t('aggregator.shoppingEmpty')}
    </p> : <section aria-label={t('aggregator.shoppingList')} className="mp-card divide-y divide-border">
      {Array.from(rows, ([key, { item, alerts }]) => {
        const name = item.itemName;
        const hasReminder = alerts.some(alert => !alert.sentAt);
        return <article key={key} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-3 py-2">
          <div className="flex items-center gap-3 min-w-0 flex-[1_1_210px]">
            <AggregatorItemVisual language={i18n.language} variant="compact" icons={resolveAggregatorItemIcons('shop', { item_name: name })} />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="font-semibold break-words min-w-0">{nameOf(name)}</h3>
                {[item.catalogCategory, item.catalogQuality].map((tag, i) =>
                  tag && <span key={i} className="mp-badge mp-badge-neutral">{tag}</span>)}
              </div>
              {alerts.map(alert => <div key={alert.id} className="flex flex-wrap items-center gap-x-2 text-xs text-text-secondary">
                <time dateTime={new Date(alert.remindAt).toISOString()}>{time.format(alert.remindAt)}</time>
                <span>{alert.unconfirmed ? t('notification.deliveryStatus.unknown')
                  : alert.sentAt ? t('aggregator.subscriptions.sent') : t('aggregator.subscriptions.pending')}</span>
                <Button size="sm" iconOnly icon={<X size={13} />} ariaLabel={t('aggregator.subscriptions.remove')}
                  tooltip={t('aggregator.subscriptions.remove')} onClick={() => removeAlert(alert.id)} />
              </div>)}
            </div>
          </div>
          <div className={item.quantity ? "flex flex-wrap items-center gap-1 ml-auto" : "flex flex-wrap items-center gap-1 ml-auto pe-9"}>
            <SellerButton itemName={name} source={source} capacity={capacity}
              renderPreview={renderPreview} renderRandomVisit={renderRandomVisit} renderCode={renderCode} />
            <div className="flex w-[106px] justify-center">
              {item.quantity > 0 ? <QuantityControl item={item} onChange={value => onQuantity(item, value)} />
                : <Button iconOnly icon={<ShoppingCart size={16} />} ariaLabel={t('aggregator.addShoppingItem')}
                    tooltip={t('aggregator.addShoppingItem')} onClick={() => onQuantity(item, 1)} />}
            </div>
            {onReminder && <Button iconOnly icon={hasReminder ? <BellRing size={16} className="text-accent" /> : <Bell size={16} />}
              ariaLabel={t('aggregator.subscriptions.add')} tooltip={t('aggregator.subscriptions.add')}
              onClick={() => onReminder(name)} />}
            {item.quantity > 0 && <Button iconOnly icon={<Trash2 size={16} />} ariaLabel={t('aggregator.removeShoppingItem')}
              tooltip={t('aggregator.removeShoppingItem')} onClick={() => onQuantity(item, 0)} />}
          </div>
        </article>;
      })}
    </section>}
  </div>;
}
