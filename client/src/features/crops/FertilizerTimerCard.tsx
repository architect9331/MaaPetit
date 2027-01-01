import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowUpRight, Sprout } from 'lucide-react';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { uiLanguage } from '@/i18n';
import { useFertilizerTimer } from '@/records/fertilizerTimer/store';
import { useAppStore } from '@/stores/appStore';
import { canObserveFertilizer } from '@/types/exploration';
import { isTauri } from '@/utils/paths';
import { formatDuration } from './duration';

/** 正在发酵的那一桶：还要多久，能取消，好了能清掉；没开提醒时指到开的地方 */
export function FertilizerTimerCard({ onClose, onOpenAssist }: {
  onClose: () => void;
  onOpenAssist?: () => void;
}) {
  const { t, i18n } = useTranslation();
  const label = (key: string) => t('cropWorkbench.fertilizerTimer.' + key);
  const enabled = useAppStore(s => s.explorationSettings.AssistFertilizerReminder);
  const notifications = useAppStore(s => s.externalNotification.delivery.enable);
  const { timer, clockAhead, failed, load, clear } = useFertilizerTimer();
  // What the clock of the host shows. It is asked with every picture of the page, and a tick asks for another one
  const now = Date.now() + clockAhead;
  const [, tick] = useState(0);
  const [confirmId, setConfirmId] = useState<string>();

  useEffect(() => {
    const again = () => void load();
    again();
    window.addEventListener('focus', again);
    return () => window.removeEventListener('focus', again);
  }, [load]);

  // Only the host can turn cancellation into a one-click clear, even when the
  // browser's clock is fast or the host is still restoring notification channels.
  const finished = timer?.handled;
  useEffect(() => {
    if (!timer || finished) return;
    const clock = window.setInterval(() => {
      tick((seconds) => seconds + 1);
      if (Date.now() + clockAhead < timer.dueAt) return;
      window.clearInterval(clock);
      void load();
    }, 1000);
    return () => window.clearInterval(clock);
  }, [timer, finished, clockAhead, load]);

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
          onConfirm={() => { setConfirmId(undefined); void clear(timer.id); }} onCancel={() => setConfirmId(undefined)} />
      </>}
      {failed && <div role="alert">{label('error')} <button className={link} onClick={() => void load()}>{t('common.retry')}</button></div>}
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
