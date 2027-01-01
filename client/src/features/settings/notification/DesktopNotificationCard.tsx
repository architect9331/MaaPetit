import { DisclosureChevron } from '@/components/ui/Disclosure';
import { Send } from 'lucide-react';
import { ChannelAutomatic } from './ChannelAutomatic';
import { DeliveryReceipt } from './DeliveryReceipt';
import { useTranslation } from 'react-i18next';
import type { ChannelDeliveryResult } from '@/stores/types';

export type Capability = 'pending' | 'unsupported' | 'unregistered' | 'denied' | 'unavailable' | 'ready';

export type DesktopAction = boolean | 'check' | 'test' | 'remove';

interface Props {
  expanded: boolean;
  onToggle: () => void;
  enabled: boolean;
  capability: Capability;
  busy: boolean;
  receipt?: ChannelDeliveryResult;
  saveFailed?: boolean;
  update: (action: DesktopAction) => Promise<void>;
}

export function DesktopNotificationCard({
  enabled, capability, busy, receipt, saveFailed, update, expanded, onToggle,
}: Props) {
  const { t } = useTranslation();
  const ready = capability === 'ready';
  const blocked = busy || capability === 'unsupported';
  const name = t('notification.desktop.name');
  return (
    <div className="mp-card overflow-hidden">
      <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0 flex-1 basis-48 flex flex-col gap-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-semibold text-text-primary">{name}</span>
            <span role="status" className={`mp-pill mp-pill-wrap ${ready ? 'mp-pill-ok' : 'mp-pill-warn'}`}>
              {t(`notification.desktop.${capability}`)}
            </span>
          </div>
          <span className="text-xs text-text-muted">{t('notification.desktop.summary')}</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <ChannelAutomatic channel={name} value={enabled} disabled={blocked} onChange={next => void update(next)} />
          {expanded && <>
            <button type="button" className="mp-btn mp-btn-sm" disabled={busy} onClick={() => void update('check')}>
              {t('notification.desktop.check')}
            </button>
            <button type="button" className="mp-btn mp-btn-sm" disabled={blocked} onClick={() => void update('test')}>
              <Send size={14} />
              {t('notification.desktop.test')}
            </button>
            <button type="button" className="mp-btn mp-btn-sm mp-btn-ghost text-error hover:text-error"
              disabled={blocked} onClick={() => void update('remove')}>
              {t('common.delete')}
            </button>
          </>}
          <button type="button" className="mp-btn mp-btn-sm mp-btn-ghost" aria-expanded={expanded} onClick={onToggle}>
            <span>{expanded ? t('notification.collapse') : t('notification.edit')}</span>
            <DisclosureChevron expanded={expanded} />
          </button>
        </div>
      </div>
      {expanded && <div className="space-y-2 border-t border-border bg-bg-canvas p-4 text-xs text-text-secondary">
        <p className="leading-5">{t('notification.desktop.hint')}</p>
        {receipt && <div role="status">{t('notification.desktop.test')} · <DeliveryReceipt result={receipt} /></div>}
      </div>}
      {saveFailed && (
        <p role="alert" className={expanded ? 'border-t border-border px-4 py-2 text-xs text-error' : 'px-4 pb-3 text-xs text-error'}>
          {t('notification.desktop.saveFailed')}
        </p>
      )}
    </div>
  );
}
