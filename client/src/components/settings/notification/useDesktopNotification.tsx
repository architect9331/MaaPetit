import { useEffect, useRef, useState } from 'react';
import { DesktopNotificationCard, type Capability, type DesktopAction } from './DesktopNotificationCard';
import { invoke } from '@tauri-apps/api/core';
import type { ChannelDeliveryResult } from '@/notifications/delivery';

type Reply = [boolean, Capability, ChannelDeliveryResult | null];

export function useDesktopNotification(desktop: boolean, locale?: string) {
  const [[enabled, capability], setState] = useState<[boolean, Capability]>([false, 'unsupported']);
  const [receipt, setReceipt] = useState<ChannelDeliveryResult>();
  const [testRevision, setTestRevision] = useState(0);
  const [editor, setEditor] = useState<'initial' | 'expanded' | 'collapsed'>('initial');
  const [busy, setBusy] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const pending = useRef(false);
  const revision = useRef(0);

  async function update(action: DesktopAction | 'refresh') {
    if (!desktop || pending.current) return;
    const silent = action === 'refresh';
    const test = action === 'test';
    const enabled = typeof action === 'boolean' ? action : action === 'remove' ? false : undefined;
    const request = ++revision.current;
    if (!silent) {
      pending.current = true;
      setBusy(true);
    }
    if (test) setReceipt(undefined);
    try {
      const [active, status, result] = await invoke<Reply>('desktop_notification', { enabled, test, locale });
      if (revision.current !== request) return;
      setState([active, status]);
      // Windows may decline an enable request without attempting to save. Disabling must be confirmed.
      if (enabled !== undefined) setSaveFailed(!enabled && active);
      if (typeof action === 'boolean') {
        setEditor(current => current === 'initial' ? 'collapsed' : current);
      }
      if (action === 'remove' && !active) {
        setEditor('initial');
        setReceipt(undefined);
      }
      if (result) setReceipt(result);
    } catch {
      if (revision.current !== request) return;
      if (enabled !== undefined) setSaveFailed(true);
      // Disabling immediately retires the in-process grant, even if registry persistence failed.
      setState(([active]) => [enabled === false ? false : active, 'unavailable']);
      if (test) setReceipt({
        id: 'desktop', type: 'systemNotification', status: 'unknown', success: false,
        error: null, phase: null, acceptedSegments: 0, totalSegments: null,
        currentSegment: { index: null, state: 'unknown' }, safeErrorCode: null,
      });
    } finally {
      if (test) setTestRevision(value => value + 1);
      if (!silent) {
        pending.current = false;
        setBusy(false);
      }
    }
  }
  useEffect(() => {
    if (!desktop) return;
    const refresh = () => void update('refresh');
    refresh();
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [desktop, locale]);
  return {
    testRevision,
    add: () => setEditor('expanded'),
    visible: capability !== 'unsupported' && (editor !== 'initial' || enabled || saveFailed),
    supported: capability !== 'unsupported',
    active: enabled && capability === 'ready',
    panel: <DesktopNotificationCard
      {...{ enabled, capability, busy, receipt, saveFailed, update }}
      expanded={editor === 'expanded'}
      onToggle={() => setEditor(current => current === 'expanded' ? 'collapsed' : 'expanded')}
    />,
  };
}
