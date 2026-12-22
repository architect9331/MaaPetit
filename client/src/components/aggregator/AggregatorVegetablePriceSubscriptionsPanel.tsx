import { useTranslation } from 'react-i18next';
import { BellOff, BellRing, TrendingUp } from 'lucide-react';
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

  const add = (scope: string | null) => {
    const result = addAggregatorVegetablePriceSubscription(subscriptions, scope);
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
  const toggle = (crop: string | null) => {
    const subscription = subscriptions.find(entry => entry.crop === crop);
    const label = crop ? marketItemName(crop, i18n.language) : t('aggregator.priceSubscriptions.allCrops');
    const disabled = !subscription && atLimit;
    return <button key={crop ?? '*'} type="button" role="switch" aria-checked={!!subscription} aria-label={label}
      disabled={disabled} data-mp-tooltip={disabled ? limitHint : undefined}
      onClick={() => subscription ? remove(subscription.id) : add(crop)}
      className={`mp-card flex items-center text-start min-w-0 gap-3 px-3 transition-colors disabled:opacity-50 enabled:cursor-pointer enabled:hover:border-border-strong ${crop ? 'py-2' : 'py-3'} ${subscription ? '!border-accent/50 !bg-[var(--mp-accent-soft)]' : ''}`}>
      {crop
        ? <AggregatorItemVisual variant="compact" language={i18n.language} icons={resolveAggregatorItemIcons('vegetable_price', crop)} />
        : <span className="size-9 shrink-0 grid place-items-center text-accent"><TrendingUp size={22} /></span>}
      <span className="flex-1 min-w-0">
        <span className="block font-semibold break-words">{label}</span>
        {!crop && <span className="block text-caption text-text-secondary">{t('aggregator.priceSubscriptions.allScope')}</span>}
      </span>
      <SwitchTrack checked={!!subscription} />
    </button>;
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
      {toggle(null)}
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-3 text-body text-text-secondary">
          <h3 className="font-semibold text-text-primary">{t('aggregator.priceSubscriptions.cropScope')}</h3>
          <span className={`shrink-0 tabular-nums ${atLimit ? 'text-warning' : 'text-text-muted'}`} data-mp-tooltip={limitHint}>
            {subscriptions.length} / {MAX_VEGETABLE_PRICE_SUBSCRIPTIONS}
          </span>
        </div>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(204px,100%),1fr))] gap-2">
          {DEFAULT_VEGETABLE_CROPS.map(toggle)}
        </div>
      </div>
    </section>
  );
}
