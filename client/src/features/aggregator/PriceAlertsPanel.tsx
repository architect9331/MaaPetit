import { HelpTip } from '@/components/ui/HelpTip';
import { useId, useState } from 'react';
import { CROP_PRICE_RANGES, DEFAULT_VEGETABLE_CROPS } from '@/catalog/listing';
import { SelectDropdown } from '@/components/ui/SelectDropdown';
import { useTranslation } from 'react-i18next';
import { BellOff, BellRing } from 'lucide-react';
import { toast } from 'sonner';
import { gameItemName } from '@/catalog/itemNames';
import { addPriceAlert, removePriceAlert, setPriceTarget, usePriceAlerts } from '@/records/priceAlerts/store';
import { SwitchTrack } from '@/components/ui/SwitchTrack';
import { AggregatorItemVisual } from './AggregatorItemVisual';
import { listingIcons } from './listingIcons';

export function PriceAlertsPanel({
  notificationConfigured,
  onOpenNotificationSettings,
}: {
  notificationConfigured: boolean | null;
  onOpenNotificationSettings: () => void;
}) {
  const { t, i18n } = useTranslation();
  const alerts = usePriceAlerts();
  const id = useId();
  const [drafts, setDrafts] = useState<Record<string, number>>({});
  const notSaved = () => { toast.error(t('aggregator.priceSubscriptions.saveFailed')); };
  const add = (crop: string, target: number) => {
    const result = addPriceAlert(crop, target);
    if (result === 'unsaved') notSaved();
    else if (result !== 'added') toast.info(t(`aggregator.priceSubscriptions.${result}`));
  };

  const toggle = (crop: string) => {
    const alert = alerts.find(entry => entry.crop === crop);
    const label = gameItemName(crop, i18n.language);
    const [min, max] = CROP_PRICE_RANGES[crop];
    const target = alert?.target ?? drafts[crop] ?? max;
    const changeTarget = (value: number) => {
      if (value === target) return;
      if (alert && !setPriceTarget(alert.id, value)) return notSaved();
      setDrafts(previous => ({ ...previous, [crop]: value }));
    };
    return <div key={crop}
      className={`mp-card flex items-center min-w-0 gap-2 px-3 py-2 transition-colors ${alert ? '!border-accent/50 !bg-[var(--mp-accent-soft)]' : ''}`}>
      <label htmlFor={`${id}-${crop}`} className="flex flex-1 items-center min-w-0 gap-2 cursor-pointer hover:text-accent">
        <AggregatorItemVisual variant="compact" language={i18n.language} icons={listingIcons('vegetable_price', crop)} />
        <span className="flex-1 text-start min-w-0 font-semibold break-words">{label}</span>
      </label>
      {alert && <SelectDropdown ariaLabel={label + ' ' + t('aggregator.priceSubscriptions.target')}
        className="w-[84px] shrink-0 tabular-nums" triggerClassName="mp-control-xs"
        minMenuWidth={100} value={String(target)}
        options={Array.from({ length: max - min + 1 }, (_, i) => ({ value: String(max - i), label: `≥ ${max - i}` }))}
        onChange={value => changeTarget(Number(value))} />}
      <button id={`${id}-${crop}`} type="button" role="switch" aria-checked={!!alert} aria-label={label}
        onClick={() => {
          if (!alert) return add(crop, target);
          setDrafts(previous => ({ ...previous, [crop]: target }));
          if (!removePriceAlert(alert.id)) notSaved();
        }}
        className="inline-flex shrink-0 items-center h-9 cursor-pointer rounded-md focus-visible:outline-2 focus-visible:outline-accent">
        <SwitchTrack checked={!!alert} />
      </button>
    </div>;
  };
  const setup = notificationConfigured === false;
  const settingsLabel = t('aggregator.priceSubscriptions.openNotificationSettings');
  return (
    <section className="flex flex-col gap-4" aria-labelledby="aggregator-price-subscriptions-heading">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-2">
          <h2 id="aggregator-price-subscriptions-heading" className="text-title font-semibold">{t('aggregator.priceSubscriptions.title')}</h2>
          <HelpTip alwaysVisible content={[t('aggregator.priceSubscriptions.cropScope'), t('aggregator.priceSubscriptions.refreshHint')].join('\n')} />
        </div>
        <button type="button" onClick={onOpenNotificationSettings}
          className={`mp-btn mp-btn-sm ${setup ? 'text-warning' : 'mp-btn-ghost'}`}
          aria-label={setup ? `${t('aggregator.priceSubscriptions.setup')} ${settingsLabel}` : settingsLabel}
          data-mp-tooltip={setup ? t('aggregator.priceSubscriptions.notificationSetupHint') : settingsLabel}>
          {setup ? <BellOff size={16} /> : <BellRing size={16} />}
          {setup ? t('aggregator.priceSubscriptions.setup') : settingsLabel}
        </button>
      </div>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(260px,100%),1fr))] gap-2">
        {DEFAULT_VEGETABLE_CROPS.map(toggle)}
      </div>
    </section>
  );
}
