import { useEffect, useRef, useState } from 'react';
import { DesktopNotificationCard, type Capability } from './DesktopNotificationCard';
import { invoke } from '@tauri-apps/api/core';
import type { ChannelDeliveryResult } from '@/notifications/delivery';

type Reply = [boolean, Capability, ChannelDeliveryResult | null];

export function useDesktopNotification(desktop: boolean, locale?: string) {
  const [[enabled, capability], setState] = useState<[boolean, Capability]>([false, 'unavailable']);
  const [receipt, setReceipt] = useState<ChannelDeliveryResult['status']>();
  const [testRevision, setTestRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);

  async function update(enabled?: boolean, test = false) {
    if (!desktop || pending.current) return;
    pending.current = true;
    setBusy(true);
    if (test) setReceipt(undefined);
    try {
      const [active, status, result] = await invoke<Reply>('desktop_notification', { enabled, test, locale });
      setState([active, status]);
      if (result) setReceipt(result.status);
    } catch {
      setState(([active]) => [active, 'unavailable']);
      if (test) setReceipt('unknown');
    } finally {
      if (test) setTestRevision(value => value + 1);
      pending.current = false;
      setBusy(false);
    }
  }
  useEffect(() => {
    if (!desktop) return;
    const refresh = () => void update();
    refresh();
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [desktop, locale]);
  return {
    testRevision,
    enabled,
    supported: capability !== 'unsupported',
    active: enabled && capability === 'ready',
    panel: <DesktopNotificationCard {...{ enabled, capability, busy, receipt, update }} />,
  };
}
