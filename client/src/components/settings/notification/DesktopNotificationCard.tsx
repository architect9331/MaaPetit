import { DisclosureSummary } from '@/components/ui/Disclosure';
import { ChannelAutomatic } from './ChannelAutomatic';
import { DeliveryReceipt } from './DeliveryReceipt';
import { useTranslation } from 'react-i18next';
import type { ChannelDeliveryResult } from '@/stores/types';

export type Capability = 'pending' | 'unsupported' | 'unregistered' | 'denied' | 'unavailable' | 'ready';

interface Props {
  enabled: boolean;
  capability: Capability;
  busy: boolean;
  receipt?: ChannelDeliveryResult;
  saveFailed?: boolean;
  update: (enabled?: boolean, test?: boolean) => Promise<void>;
}

export function DesktopNotificationCard({ enabled, capability, busy, receipt, saveFailed, update }: Props) {
  const { t } = useTranslation();
  const ready = capability === 'ready';
  const blocked = busy || capability === 'unsupported';
  return (
    <div className="mp-card space-y-2 px-4 py-3 text-xs">
      <div className="flex flex-wrap items-center gap-3">
        <span className="font-bold">{t('notification.desktop.name')}</span>
        <ChannelAutomatic channel={t('notification.desktop.name')} value={enabled}
          disabled={blocked} onChange={(next) => void update(next)} />
        <span role="status" className={ready ? 'mp-pill mp-pill-ok' : 'mp-pill mp-pill-warn'}>{t(`notification.desktop.${capability}`)}</span>
        <button type="button" className="mp-btn mp-btn-sm" disabled={busy} onClick={() => void update()}>{t('notification.desktop.check')}</button>
        <button type="button" className="mp-btn mp-btn-sm" disabled={blocked} onClick={() => void update(undefined, true)}>{t('notification.desktop.test')}</button>
        {receipt && <span role="status">{t('notification.desktop.test')} · <DeliveryReceipt result={receipt} /></span>}
      </div>
      {saveFailed && <p role="alert" className="text-error">{t('notification.desktop.saveFailed')}</p>}
      <details className="text-text-secondary">
        <DisclosureSummary>{t('notification.desktop.summary')}</DisclosureSummary>
        <p className="mt-2 leading-5">{t('notification.desktop.hint')}</p>
      </details>
    </div>
  );
}
