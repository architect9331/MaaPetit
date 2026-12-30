import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowUpRight, Sprout } from 'lucide-react';
import { uiLanguage } from '@/i18n';
import { formatDuration } from './duration';
import { command, query, watchJournal } from '@/services/hostClient';
import { isTauri } from '@/utils/paths';
import { canObserveFertilizer } from '@/types/exploration';
import { useAppStore } from '@/stores/appStore';
import { ConfirmDialog } from '@/components/ConfirmDialog';

interface FertilizerTimer {
  id: string;
  bags: number;
  minutes: number;
  startedAt: number;
  dueAt: number;
  hostNow: number;
  handled: boolean;
}

export function FertilizerTimerCard({ onClose, onOpenAssist }: {
  onClose: () => void;
  onOpenAssist?: () => void;
}) {
  const { t, i18n } = useTranslation();
  const label = (key: string) => t('cropWorkbench.fertilizerTimer.' + key);
  const enabled = useAppStore(s => s.explorationSettings.AssistFertilizerReminder);
  const notifications = useAppStore(s => s.externalNotification.delivery.enable);
  const [timer, setTimer] = useState<FertilizerTimer | null>();
  const [now, setNow] = useState(Date.now);
  const [confirmId, setConfirmId] = useState<string>();
  const [failed, setFailed] = useState(false);
  const request = useRef(0);
  const hostOffset = useRef(0);
  const refresh = useCallback(async () => {
    const seq = ++request.current;
    try {
      const next = await query<FertilizerTimer | null>('get_fertilizer_timer', '/fertilizer-timer');
      if (seq !== request.current) return;
      const localNow = Date.now();
      hostOffset.current = next ? next.hostNow - localNow : 0;
      setNow(next?.hostNow ?? localNow);
      setTimer(next);
      setFailed(false);
    } catch {
      if (seq === request.current) setFailed(true);
    }
  }, []);

  useEffect(() => {
    const unwatch = watchJournal('fertilizer-timer-changed', refresh);
    void refresh();
    window.addEventListener('focus', refresh);
    return () => {
      request.current++;
      window.removeEventListener('focus', refresh);
      unwatch();
    };
  }, [refresh]);

  // Only the host can turn cancellation into a one-click clear, even when the
  // browser's clock is fast or the host is still restoring notification channels.
  const finished = timer?.handled;
  useEffect(() => {
    if (!timer || finished) return;
    const tick = window.setInterval(() => {
      const current = Date.now() + hostOffset.current;
      setNow(current);
      if (current >= timer.dueAt) {
        window.clearInterval(tick);
        void refresh();
      }
    }, 1000);
    return () => window.clearInterval(tick);
  }, [timer, finished, refresh]);

  const clear = async (id: string) => {
    setConfirmId(undefined);
    try {
      await command('clear_fertilizer_timer', '/fertilizer-timer/clear', { id });
      await refresh();
    } catch {
      setFailed(true);
    }
  };
  if (!canObserveFertilizer && !timer && !failed) return null;
  const openAssist = () => {
    onClose();
    if (onOpenAssist) onOpenAssist();
    else useAppStore.getState().setCurrentPage('assist');
  };
  const openNotifications = () => {
    onClose();
    const store = useAppStore.getState();
    store.setSettingsTargetSection('notification');
    store.setCurrentPage('settings');
  };
  const link = 'inline-flex items-center gap-1 font-semibold text-accent hover:underline';
  const remaining = timer ? Math.max(0, Math.ceil((timer.dueAt - now) / 1000)) : 0;
  const countdown = [Math.floor(remaining / 3600), Math.floor(remaining / 60) % 60, remaining % 60]
    .map(part => String(part).padStart(2, '0')).join(':');
  const progress = timer ? Math.max(0, Math.min(100, Math.floor(100 * (now - timer.startedAt) / (timer.dueAt - timer.startedAt)))) : 0;

  return (
    <section className="mp-surface space-y-3 p-4 text-xs text-text-secondary">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <h3 className="flex items-center gap-2 text-sm font-bold text-text-primary">
          <Sprout className="h-4 w-4 text-accent" />{label('title')}
        </h3>
        {timer && <span className="font-semibold text-accent">{finished ? label('complete') : label('active')}</span>}
        {timer === null && enabled && <span>{label('empty')}</span>}
        {timer && <button type="button" className="ml-auto hover:text-danger" onClick={() => finished ? void clear(timer.id) : setConfirmId(timer.id)}>
          {label(finished ? 'clear' : 'cancel')}
        </button>}
      </div>
      {timer && <>
        <div className="flex flex-wrap items-center gap-x-7 gap-y-2">
          {!finished && <div>
            <div>{label('remaining')}</div>
            <div role="timer" className="text-2xl font-bold tabular-nums text-accent">{countdown}</div>
          </div>}
          <div>
            <div>{label('due')}</div>
            <div className="text-base font-semibold tabular-nums text-text-primary">
              {new Date(timer.dueAt).toLocaleString(uiLanguage(i18n.language), {
                month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
              })}
            </div>
          </div>
          <span className="ml-auto">{t('cropWorkbench.fertilizerTimer.bags', { count: timer.bags })} · {t('cropWorkbench.fermentTimeLabel')} {formatDuration(timer.minutes, t)}</span>
        </div>
        {!finished && <div className="flex items-center gap-3 tabular-nums">
          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-bg-tertiary">
            <div className="h-full rounded-full bg-accent" style={{ width: progress + '%' }} />
          </div>
          {progress}%
        </div>}
        <ConfirmDialog open={!finished && timer.id === confirmId} title={label('cancel')} message={label('confirm')}
          confirmText={label('cancel')} cancelText={label('keep')} destructive confirmOnEnter={false}
          onConfirm={() => void clear(timer.id)} onCancel={() => setConfirmId(undefined)} />
      </>}
      {failed && <div role="alert">{label('error')} <button className={link} onClick={refresh}>{t('common.retry')}</button></div>}
      {(!enabled || !notifications) && <div className="flex flex-wrap gap-x-5 gap-y-2">
        {!enabled && (isTauri() && canObserveFertilizer ? <button type="button" className={link} onClick={openAssist}>
          {label('disabled')} · {t('redesign.nav.assist')} <ArrowUpRight size={14} />
        </button> : <span>{label('desktop')}</span>)}
        {!notifications && <button type="button" className={link} onClick={openNotifications}>
          {label('muted')} · {t('aggregator.subscriptions.openNotificationSettings')} <ArrowUpRight size={14} />
        </button>}
      </div>}
    </section>
  );
}
