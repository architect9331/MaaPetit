import { SwitchButton } from '@/components/FormControls';
import { useTranslation } from 'react-i18next';
import type { ChannelDeliveryResult } from '@/stores/types';

export type Capability = 'pending' | 'unsupported' | 'unregistered' | 'denied' | 'unavailable' | 'ready';

interface Props {
  enabled: boolean;
  capability: Capability;
  busy: boolean;
  receipt?: ChannelDeliveryResult['status'];
  update: (enabled?: boolean, test?: boolean) => Promise<void>;
}

export function DesktopNotificationCard({ enabled, capability, busy, receipt, update }: Props) {
  const { t } = useTranslation();
  const ready = capability === 'ready';
  const blocked = busy || capability === 'unsupported';
  return (
    <div className="mp-card space-y-2 px-4 py-3 text-xs">
      <div className="flex flex-wrap items-center gap-3">
        <span className="font-bold">{t('notification.desktop.name')}</span>
        <SwitchButton ariaLabel={t('notification.desktop.name')} value={enabled}
          disabled={blocked} onChange={(next) => void update(next)} />
        <span role="status" className={ready ? 'text-success' : 'text-warning'}>{t(`notification.desktop.${capability}`)}</span>
        <button type="button" className="mp-btn mp-btn-sm" disabled={busy} onClick={() => void update()}>{t('notification.desktop.check')}</button>
        <button type="button" className="mp-btn mp-btn-sm" disabled={blocked} onClick={() => void update(undefined, true)}>{t('notification.desktop.test')}</button>
        {receipt && <span role="status">{t('notification.desktop.test')} · {t(`notification.deliveryStatus.${receipt}`)}</span>}
      </div>
      <details className="text-text-secondary">
        <summary className="cursor-pointer">{t('notification.desktop.summary')}</summary>
        <p className="mt-2 leading-5">{t('notification.desktop.hint')}</p>
      </details>
    </div>
  );
}
