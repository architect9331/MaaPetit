import { useState } from 'react';
import { Bell, BellRing, Minus, Plus, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { normalizeShoppingName, type ShoppingItem } from '@/aggregator/shoppingList';
import type { AggregatorSource } from '@/types/config';
import { SellerButton, useSellerCapacity, type CodeRenderer } from './SellerCodes';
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

export function ShoppingList({ items, nameOf, onQuantity, source, renderCode, renderPreview, onReminder, reminders }: {
  items: ShoppingItem[];
  nameOf: (name: string) => string;
  onQuantity: (item: ShoppingItem, quantity: number) => void;
  source: AggregatorSource;
  renderCode: CodeRenderer;
  renderPreview: CodeRenderer;
  onReminder?: (name: string) => void;
  reminders: Set<string>;
}) {
  const { t } = useTranslation();
  const { listRef, capacity } = useSellerCapacity();
  if (!items.length) return <p className="flex-1 min-h-56 grid place-items-center text-center text-text-secondary">
    {t('aggregator.shoppingEmpty')}
  </p>;
  return <div ref={listRef} aria-label={t('aggregator.shoppingList')} className="mp-card @container divide-y divide-border">
    {items.map(item => {
      const name = item.itemName;
      const hasReminder = reminders.has(normalizeShoppingName(name));
      return <article key={name} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-3 py-2">
        <div className="flex items-center gap-3 min-w-0 flex-[1_1_210px]">
          <AggregatorItemVisual variant="compact" icons={resolveAggregatorItemIcons('shop', { item_name: name })} />
          <h3 className="font-semibold break-words min-w-0">{nameOf(name)}</h3>
          {[item.catalogCategory, item.catalogQuality].map((tag, i) =>
            tag && <span key={i} className="mp-badge mp-badge-neutral">{tag}</span>)}
        </div>
        <div className="flex flex-wrap items-center gap-1 ml-auto">
          <SellerButton itemName={name} source={source} capacity={capacity}
            renderPreview={renderPreview} renderCode={renderCode} />
          <QuantityControl item={item} onChange={value => onQuantity(item, value)} />
          {onReminder && <Button iconOnly icon={hasReminder ? <BellRing size={16} className="text-accent" /> : <Bell size={16} />}
            ariaLabel={t('aggregator.subscriptions.add')} tooltip={t('aggregator.subscriptions.add')}
            onClick={() => onReminder(name)} />}
          <Button iconOnly icon={<Trash2 size={16} />} ariaLabel={t('aggregator.removeShoppingItem')}
            tooltip={t('aggregator.removeShoppingItem')} onClick={() => onQuantity(item, 0)} />
        </div>
      </article>;
    })}
  </div>;
}
