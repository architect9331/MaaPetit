import { useState } from 'react';
import { Bell, BellRing, Minus, Plus, Trash2, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { normalizeShoppingName, type ShoppingItem } from '@/aggregator/shoppingList';
import type { AggregatorSource } from '@/types/config';
import { SellerButton, type CodeRenderer } from './SellerCodes';
import { toast } from 'sonner';
import { uiLanguage } from '@/i18n';
import { removeAggregatorItemSubscription, type AggregatorItemSubscription } from '@/aggregator/aggregatorItemSubscriptions';
import { FloatingScroll } from '../ui/FloatingScroll';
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
  return <div className="mp-segmented shrink-0 [&_.mp-action]:[--mp-action-size:var(--mp-control-xs)]">
    <Button size="sm" iconOnly icon={<Minus size={14} />} ariaLabel={minusLabel} tooltip={removing ? minusLabel : undefined}
      disabled={!allowRemoval && item.quantity <= 1} onClick={() => onChange(item.quantity - 1)} />
    <input aria-label={label} inputMode="numeric" value={draft ?? item.quantity}
      className="w-7 min-w-0 bg-transparent text-center tabular-nums text-body font-semibold text-accent"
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

export function ShoppingList({ items, nameOf, onQuantity, source, renderCode, onReminder, reminders, panelOpen, closePanel, onSaveReminders }: {
  items: ShoppingItem[];
  nameOf: (name: string) => string;
  onQuantity: (item: ShoppingItem, quantity: number) => void;
  source: AggregatorSource;
  renderCode: CodeRenderer;
  onReminder?: (name: string) => void;
  reminders: AggregatorItemSubscription[];
  panelOpen: boolean;
  closePanel: () => void;
  onSaveReminders: (items: AggregatorItemSubscription[]) => boolean;
}) {
  const { t, i18n } = useTranslation();
  const counts = new Map<string, number>();
  for (const reminder of reminders) {
    if (reminder.sentAt) continue;
    const key = normalizeShoppingName(reminder.itemName);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const time = new Intl.DateTimeFormat(uiLanguage(i18n.language), { dateStyle: 'medium', timeStyle: 'short' });
  const removeAlert = (id: string) => {
    if (onSaveReminders(removeAggregatorItemSubscription(reminders, id))) {
      toast.success(t('aggregator.subscriptions.removed'));
    } else {
      toast.error(t('aggregator.subscriptions.saveFailed'));
    }
  };
  return <div className="flex min-h-0 flex-1">
    <FloatingScroll frameClassName={panelOpen ? 'flex-1 @max-[860px]:hidden!' : 'flex-1'}
      className="px-[var(--mp-page-gutter)] py-4 @container">
      {!items.length ? <p className="min-h-56 grid place-items-center text-center text-text-secondary">
        {t('aggregator.shoppingEmpty')}
      </p> : <section aria-label={t('aggregator.shoppingList')} className="mp-card divide-y divide-border">
        {items.map(item => {
          const name = item.itemName;
          const key = normalizeShoppingName(name);
          const count = counts.get(key) ?? 0;
          return <article key={key} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-3 py-2">
            <div className="flex items-center gap-3 min-w-0 flex-[1_1_176px]">
              <AggregatorItemVisual language={i18n.language} variant="compact" icons={resolveAggregatorItemIcons('shop', { item_name: name })} />
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="font-semibold break-words min-w-0">{nameOf(name)}</h3>
                  {[item.catalogCategory, item.catalogQuality].map((tag, i) =>
                    tag && <span key={i} className="mp-badge mp-badge-neutral">{tag}</span>)}
                </div>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1 ms-auto max-w-full">
              <SellerButton key={source} itemName={name} source={source}
                renderCode={renderCode} />
              <div className="flex w-[94px] justify-center">
                <QuantityControl item={item} onChange={value => onQuantity(item, value)} />
              </div>
              {onReminder && <Button iconOnly className="relative" icon={<Bell size={16} />}
                trailing={<ReminderBadge count={count} />}
                ariaLabel={t('aggregator.subscriptions.add') + ' ' + nameOf(name) + (count ? ' (' + count + ')' : '')}
                tooltip={t('aggregator.subscriptions.add')} onClick={() => onReminder(name)} />}
              <Button iconOnly icon={<Trash2 size={16} />} ariaLabel={t('aggregator.removeShoppingItem')}
                tooltip={t('aggregator.removeShoppingItem')} onClick={() => onQuantity(item, 0)} />
            </div>
          </article>;
        })}
      </section>}
    </FloatingScroll>
    {panelOpen && <aside id="shopping-reminders" aria-label={t('aggregator.subscriptions.title')}
      className="flex flex-col min-h-0 w-[316px] border-s border-border bg-bg-secondary @max-[860px]:w-full @max-[860px]:border-0">
      <header className="flex items-center gap-2 px-4 py-2 border-b border-border">
        <BellRing size={16} className="text-accent" />
        <h2 className="font-semibold flex-1" data-mp-tooltip={t('aggregator.subscriptions.hint')}>{t('aggregator.subscriptions.title')}</h2>
        <Button iconOnly icon={<X size={16} />} tooltip={t('common.close')} onClick={closePanel} />
      </header>
      <FloatingScroll key={reminders[0]?.id} className="divide-y divide-border px-4">
        {!reminders.length && <p className="py-10 text-center text-text-muted">{t('aggregator.subscriptions.empty')}</p>}
        {reminders.map(alert => <article key={alert.id} className="flex items-center gap-2 py-3">
          <AggregatorItemVisual language={i18n.language} variant="compact" icons={resolveAggregatorItemIcons('shop', { item_name: alert.itemName })} />
          <div className="min-w-0 flex-1">
            <h3 className="font-semibold break-words">{nameOf(alert.itemName)}</h3>
            <time className="block text-xs tabular-nums text-text-secondary" dateTime={new Date(alert.remindAt).toISOString()}>
              {time.format(alert.remindAt)}
            </time>
            <span className={alert.sentAt ? 'text-xs text-text-muted' : 'text-xs text-accent'}>
              {alert.unconfirmed ? t('notification.deliveryStatus.unknown')
                : alert.sentAt ? t('aggregator.subscriptions.sent') : t('aggregator.subscriptions.pending')}
            </span>
          </div>
          <Button size="sm" iconOnly icon={<Trash2 size={15} />} ariaLabel={t('aggregator.subscriptions.remove') + ' ' + nameOf(alert.itemName)}
            tooltip={t('aggregator.subscriptions.remove')} onClick={() => removeAlert(alert.id)} />
        </article>)}
      </FloatingScroll>
    </aside>}
  </div>;
}

export function ReminderBadge({ count }: { count: number }) {
  return count > 0 ? <span aria-hidden="true"
    className="pointer-events-none absolute -top-0.5 -end-0.5 rounded-full bg-accent text-on-accent text-caption font-bold tabular-nums leading-4 min-w-4 px-1 text-center">
    {count}
  </span> : null;
}
