import { useRef, useState } from 'react';
import { BellRing, BellOff, Minus, Plus, Trash2, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { normalizeShoppingName, type ShoppingItem } from '@/aggregator/shoppingList';
import type { AggregatorSource } from '@/types/config';
import { SellerButton, type CodeRenderer } from './SellerCodes';
import { toast } from 'sonner';
import { uiLanguage } from '@/i18n';
import { removeAggregatorItemSubscription, type AggregatorItemSubscription } from '@/aggregator/aggregatorItemSubscriptions';
import { FloatingScroll } from '../ui/FloatingScroll';
import { ShoppingReminderPicker } from './ShoppingReminderPicker';
import { CatalogItemNameInput } from './CatalogItemNameInput';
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
    <Button size="sm" iconOnly icon={<Minus size={14} />} ariaLabel={minusLabel} tooltip={removing ? t('common.delete') : undefined}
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

export function ShoppingList({
  items, nameOf, onQuantity, source, renderCode, onReminder, reminders, panelOpen, closePanel,
  onSaveReminders, notificationConfigured, onOpenNotificationSettings,
}: {
  items: ShoppingItem[];
  nameOf: (name: string) => string;
  onQuantity: (item: ShoppingItem, quantity: number) => void;
  source: AggregatorSource;
  renderCode: CodeRenderer;
  onReminder?: () => void;
  notificationConfigured: boolean | null;
  onOpenNotificationSettings: () => void;
  reminders: AggregatorItemSubscription[];
  panelOpen: boolean;
  closePanel: () => void;
  onSaveReminders: (items: AggregatorItemSubscription[]) => boolean;
}) {
  const { t, i18n } = useTranslation();
  const reminderList = useRef<HTMLDivElement>(null);
  const [selected, setSelected] = useState('');
  const [custom, setCustom] = useState('');
  const groups = new Map<string, AggregatorItemSubscription[]>();
  for (const reminder of reminders) {
    const key = normalizeShoppingName(reminder.itemName);
    const group = groups.get(key);
    if (group) group.push(reminder);
    else groups.set(key, [reminder]);
  }
  const show = (name: string) => {
    if (reminderList.current) reminderList.current.scrollTop = 0;
    setSelected(normalizeShoppingName(name));
    onReminder?.();
  };
  const save = (next: AggregatorItemSubscription[]) => {
    if (!onSaveReminders(next)) return false;
    show(next[0].itemName);
    setCustom('');
    return true;
  };
  const picker = (name: string, additional = false) => <ShoppingReminderPicker itemName={name}
    displayName={name ? nameOf(name) : ''} subscriptions={reminders} onChange={save} additional={additional} />;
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
      </p> : <section aria-label={t('aggregator.shoppingList')} className="flex flex-col gap-1">
        {items.map(item => {
          const name = item.itemName;
          const key = normalizeShoppingName(name);
          const alerts = groups.get(key);
          const count = alerts?.filter(alert => !alert.sentAt).length ?? 0;
          return <article key={key} className="flex items-center gap-3 py-2 overflow-x-auto [scrollbar-width:none]">
            <div className="flex items-center gap-3 min-w-32 flex-1">
              <AggregatorItemVisual language={i18n.language} variant="compact" icons={resolveAggregatorItemIcons('shop', { item_name: name })} />
              <div className="min-w-0">
                <div data-tab-wheel-scroll="true" tabIndex={0}
                  className="flex items-center gap-2 whitespace-nowrap overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&>*]:shrink-0">
                  <h3 className="font-semibold">{nameOf(name)}</h3>
                  {[item.catalogCategory, item.catalogQuality].map((tag, i) =>
                    tag && <span key={i} className="mp-badge mp-badge-neutral">{tag}</span>)}
                </div>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1 ms-auto">
              <SellerButton key={source} itemName={name} source={source}
                renderCode={renderCode} />
              <div className="flex w-[94px] justify-center">
                <QuantityControl item={item} onChange={value => onQuantity(item, value)} />
              </div>
              {onReminder && (alerts ? <Button iconOnly className="relative" icon={<BellRing size={16} className="text-accent" />}
                trailing={<ReminderBadge count={count} />} aria-expanded={panelOpen && selected === key}
                aria-controls={panelOpen ? 'shopping-reminders' : undefined}
                ariaLabel={t('aggregator.subscriptions.title') + ' ' + nameOf(name) + (count ? ' (' + count + ')' : '')}
                tooltip={t('aggregator.subscriptions.title')} onClick={() => show(name)} /> : picker(name))}
              <Button iconOnly icon={<Trash2 size={16} />} ariaLabel={t('aggregator.removeShoppingItem')}
                tooltip={t('common.delete')} onClick={() => onQuantity(item, 0)} />
            </div>
          </article>;
        })}
      </section>}
    </FloatingScroll>
    {panelOpen && <aside id="shopping-reminders" aria-label={t('aggregator.subscriptions.title')}
      className="flex flex-col min-h-0 w-[316px] bg-bg-secondary @max-[860px]:w-full">
      <header className="flex items-center gap-2 px-4 py-2">
        <BellRing size={16} className="text-accent" />
        <h2 className="font-semibold flex-1" data-mp-tooltip={t('aggregator.subscriptions.hint')}>{t('aggregator.subscriptions.title')}</h2>
        {notificationConfigured === false && <Button iconOnly icon={<BellOff size={16} className="text-warning" />}
          ariaLabel={t('aggregator.subscriptions.openNotificationSettings')}
          tooltip={t('aggregator.subscriptions.notificationSetupNotice')} onClick={onOpenNotificationSettings} />}
        <Button iconOnly icon={<X size={16} />} tooltip={t('common.close')} onClick={closePanel} />
      </header>
      <FloatingScroll ref={reminderList} className="px-4">
        {Array.from(groups).sort(([a], [b]) => Number(b === selected) - Number(a === selected)).map(([key, alerts]) => {
          const name = alerts[0].itemName;
          return <article key={key} className="py-2">
            <div className="flex items-center gap-2">
              <AggregatorItemVisual language={i18n.language} variant="compact" icons={resolveAggregatorItemIcons('shop', { item_name: name })} />
              <h3 className="min-w-0 flex-1 font-semibold break-words">{nameOf(name)}</h3>
              {picker(name, true)}
            </div>
            {alerts.map(alert => <div key={alert.id} className="flex items-center gap-2 py-1">
              <div className="min-w-0 flex-1 text-xs">
                <time className="block tabular-nums text-text-secondary" dateTime={new Date(alert.remindAt).toISOString()}>
                  {time.format(alert.remindAt)}
                </time>
                <span className={alert.sentAt ? 'text-text-muted' : 'text-accent'}>
                  {alert.unconfirmed ? t('notification.deliveryStatus.unknown')
                    : alert.sentAt ? t('aggregator.subscriptions.sent') : t('aggregator.subscriptions.pending')}
                </span>
              </div>
              <Button size="sm" iconOnly icon={<Trash2 size={15} />} ariaLabel={t('aggregator.subscriptions.remove') + ' ' + nameOf(name)}
                tooltip={t('aggregator.subscriptions.remove')} onClick={() => removeAlert(alert.id)} />
            </div>)}
          </article>;
        })}
        {!reminders.length && <p className="py-6 text-center text-text-muted">{t('aggregator.subscriptions.empty')}</p>}
        <div className="flex items-center gap-2 py-3">
          <div className="flex-1 min-w-0">
            <CatalogItemNameInput value={custom} onChange={setCustom} maxLength={64}
              ariaLabel={t('aggregator.subscriptions.itemName')} placeholder={t('aggregator.subscriptions.itemPlaceholder')}
              source={source} />
          </div>
          {picker(custom, true)}
        </div>
      </FloatingScroll>
    </aside>}
  </div>;
}

function ReminderBadge({ count }: { count: number }) {
  return count > 0 ? <span aria-hidden="true"
    className="pointer-events-none absolute -top-0.5 -end-0.5 rounded-full bg-accent text-on-accent text-caption font-bold tabular-nums leading-4 min-w-4 px-1 text-center">
    {count}
  </span> : null;
}
