import { useState } from 'react';
import { CROP_PRICE_RANGES } from '@/market/listingRules';
import { SelectDropdown } from '../ui/SelectDropdown';
import { useTranslation } from 'react-i18next';
import { BellOff, BellRing } from 'lucide-react';
import { toast } from 'sonner';
import { DEFAULT_VEGETABLE_CROPS } from './aggregatorUtils';
import { marketItemName } from './aggregatorLocale';
import {
  addAggregatorVegetablePriceSubscription,
  MAX_VEGETABLE_PRICE_SUBSCRIPTIONS,
  removeAggregatorVegetablePriceSubscription,
  type AggregatorVegetablePriceSubscription,
} from '@/aggregator/aggregatorVegetablePriceSubscriptions';
import { SwitchTrack } from '../ui/SwitchTrack';
import { AggregatorItemVisual } from './AggregatorItemVisual';
import { resolveAggregatorItemIcons } from './aggregatorIcons';

export function AggregatorVegetablePriceSubscriptionsPanel({
  subscriptions,
  onChange,
  notificationConfigured,
  onOpenNotificationSettings,
}: {
  subscriptions: AggregatorVegetablePriceSubscription[];
  onChange: (next: AggregatorVegetablePriceSubscription[]) => boolean;
  notificationConfigured: boolean | null;
  onOpenNotificationSettings: () => void;
}) {
  const { t, i18n } = useTranslation();

  const [drafts, setDrafts] = useState<Record<string, number>>({});
  const add = (scope: string, target: number) => {
    const result = addAggregatorVegetablePriceSubscription(subscriptions, scope, target);
    if (result.status === 'duplicate') {
      toast.info(t('aggregator.priceSubscriptions.duplicate'));
      return;
    }
    if (result.status === 'limit') {
      toast.info(t('aggregator.priceSubscriptions.limit', { count: MAX_VEGETABLE_PRICE_SUBSCRIPTIONS }));
      return;
    }
    if (result.status !== 'added') {
      toast.info(t('aggregator.priceSubscriptions.invalid'));
      return;
    }
    if (!onChange(result.subscriptions)) {
      toast.error(t('aggregator.priceSubscriptions.saveFailed'));
      return;
    }
  };

  const remove = (id: string) => {
    if (!onChange(removeAggregatorVegetablePriceSubscription(subscriptions, id))) {
      toast.error(t('aggregator.priceSubscriptions.saveFailed'));
    }
  };

  const atLimit = subscriptions.length >= MAX_VEGETABLE_PRICE_SUBSCRIPTIONS;
  const limitHint = t('aggregator.priceSubscriptions.limit', { count: MAX_VEGETABLE_PRICE_SUBSCRIPTIONS });
  const toggle = (crop: string) => {
    const subscription = subscriptions.find(entry => entry.crop === crop);
    const label = marketItemName(crop, i18n.language);
    const disabled = !subscription && atLimit;
    const [min, max] = CROP_PRICE_RANGES[crop];
    const target = subscription?.target ?? drafts[crop] ?? max;
    const changeTarget = (value: number) => {
      if (value === target) return;
      if (subscription && !onChange(subscriptions.map(entry => entry.id === subscription.id
        ? { id: entry.id, crop, target: value } : entry))) {
        toast.error(t('aggregator.priceSubscriptions.saveFailed'));
        return;
      }
      setDrafts(previous => ({ ...previous, [crop]: value }));
    };
    return <div key={crop}
      className={`mp-card flex items-center min-w-0 gap-2 px-3 py-2 transition-colors ${subscription ? '!border-accent/50 !bg-[var(--mp-accent-soft)]' : ''}`}>
      <button type="button" role="switch" aria-checked={!!subscription} aria-label={label}
        disabled={disabled} data-mp-tooltip={disabled ? limitHint : undefined}
        onClick={() => {
          if (!subscription) return add(crop, target);
          setDrafts(previous => ({ ...previous, [crop]: target }));
          remove(subscription.id);
        }}
        className="group flex flex-1 items-center min-w-0 gap-2 disabled:opacity-50 enabled:cursor-pointer enabled:hover:text-accent">
        <AggregatorItemVisual variant="compact" language={i18n.language} icons={resolveAggregatorItemIcons('vegetable_price', crop)} />
        <span className="flex-1 text-start min-w-0 font-semibold break-words">{label}</span>
        <SwitchTrack checked={!!subscription} />
      </button>
      <SelectDropdown ariaLabel={label + ' ' + t('aggregator.priceSubscriptions.target')}
        className="w-[84px] shrink-0 tabular-nums" triggerClassName="mp-control-xs"
        minMenuWidth={100} value={String(target)} disabled={disabled}
        options={Array.from({ length: max - min + 1 }, (_, i) => ({ value: String(max - i), label: `≥ ${max - i}` }))}
        onChange={value => changeTarget(Number(value))} />
    </div>;
  };
  const setup = notificationConfigured === false;
  const settingsLabel = t('aggregator.priceSubscriptions.openNotificationSettings');
  return (
    <section className="flex flex-col gap-4" aria-labelledby="aggregator-price-subscriptions-heading">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <h2 id="aggregator-price-subscriptions-heading" className="text-title font-semibold">{t('aggregator.priceSubscriptions.title')}</h2>
        <button type="button" onClick={onOpenNotificationSettings}
          className={`mp-btn mp-btn-sm ${setup ? 'text-warning' : 'mp-btn-ghost'}`}
          aria-label={setup ? `${t('aggregator.priceSubscriptions.setup')} ${settingsLabel}` : settingsLabel}
          data-mp-tooltip={setup ? t('aggregator.priceSubscriptions.notificationSetupHint') : settingsLabel}>
          {setup ? <BellOff size={16} /> : <BellRing size={16} />}
          {setup ? t('aggregator.priceSubscriptions.setup') : settingsLabel}
        </button>
      </div>
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-3 text-body text-text-secondary">
          <h3 className="font-semibold text-text-primary">{t('aggregator.priceSubscriptions.cropScope')}</h3>
          <span className={`shrink-0 tabular-nums ${atLimit ? 'text-warning' : 'text-text-muted'}`} data-mp-tooltip={limitHint}>
            {subscriptions.length} / {MAX_VEGETABLE_PRICE_SUBSCRIPTIONS}
          </span>
        </div>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(260px,100%),1fr))] gap-2">
          {DEFAULT_VEGETABLE_CROPS.map(toggle)}
        </div>
      </div>
    </section>
  );
}
