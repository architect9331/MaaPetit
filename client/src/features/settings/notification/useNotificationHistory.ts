import { useEffect, useState } from 'react';
import { readHistory, staleHistory, type HistoryRead } from '@/services/notificationHistory';
import { onConnectionStatus } from '@/services/wsService';

export function useNotificationHistory(lastTest?: object | null, desktopTestRevision = 0): HistoryRead {
  const [read, setRead] = useState<HistoryRead>({ status: 'loading' });
  useEffect(() => {
    let active = true;
    let generation = 0;
    const refresh = () => {
      if (!active || document.visibilityState === 'hidden') return;
      const current = ++generation;
      void readHistory().then(result => {
        if (active && current === generation) setRead(result ?? staleHistory);
      });
    };
    const unsubscribe = onConnectionStatus(connected => {
      if (!active) return;
      if (connected) refresh();
      else {
        ++generation;
        setRead(staleHistory);
      }
    });
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    const timer = window.setInterval(refresh, 15_000);
    // The connection subscription may have already replayed its current status.
    if (generation === 0) refresh();
    return () => {
      active = false;
      unsubscribe();
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [lastTest, desktopTestRevision]);
  return read;
}
