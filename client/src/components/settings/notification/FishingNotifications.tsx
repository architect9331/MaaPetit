import { useTranslation } from 'react-i18next';
import { SwitchButton } from '@/components/FormControls';
import { useOptionalShell } from '@/components/shell/ShellContext';
import { catchPreviewLanguage } from '@/notifications/reportPreview';
import { taskInterval, taskProgressSpec } from '@/notifications/taskInterval';
import { useAppStore } from '@/stores/appStore';

type Props = {
  language: string;
  enabled: boolean;
  whale: boolean;
  onStyleChange: (whale: boolean) => void;
  onChange: (enabled: boolean) => void;
  automatic: boolean;
  targets?: string[];
};

export function FishingNotifications({ language, enabled, whale, onStyleChange, onChange, automatic, targets }: Props) {
  const { t } = useTranslation();
  const shell = useOptionalShell();
  const sample = { lng: catchPreviewLanguage(language) };
  const instance = useAppStore(state =>
    state.instances.find(item => item.id === state.activeInstanceId) ?? state.instances[0],
  );
  const counts = new Map<string, number>();
  const intervals = instance?.selectedTasks.flatMap(task => {
    const spec = taskProgressSpec(task.taskName);
    if (!spec) return [];
    const ordinal = (counts.get(task.taskName) ?? 0) + 1;
    counts.set(task.taskName, ordinal);
    const title = t(`notification.${spec.mode}`) + ' #' + ordinal;
    const label = task.customName ? title + ' · ' + task.customName : title;
    const interval = taskInterval(task.optionValues, spec);
    return (
      <div key={task.id} className="mp-set-row flex-wrap gap-2">
        <div className="mp-set-row-left">
          <span className="mp-set-row-label break-all">{label}</span>
          <span className="text-xs text-text-secondary">
            {typeof interval === 'number'
              ? t('notification.every', { minutes: interval })
              : t(`notification.${interval}`)}
          </span>
        </div>
        <button type="button" className="mp-btn mp-btn-sm" disabled={!shell}
          aria-label={t('notification.editTask') + ' · ' + label}
          onClick={() => {
            shell?.setShowAddTaskPanel(false);
            shell?.setSelectedTaskId(instance.id, task.id);
            shell?.navigateRootPage('main');
          }}>
          {t('notification.editTask')}
        </button>
      </div>
    );
  });

  return (
    <>
      <h3 className="text-sm font-bold text-text-primary">{t('notification.fishing')}</h3>
      <div className="mp-card">
        <div className="mp-set-row">
          <div className="mp-set-row-left">
            <span className="mp-set-row-label">{t('notification.special')}</span>
            <p className="text-xs text-text-secondary leading-5">{t('notification.specialHint')}</p>
          </div>
          <SwitchButton ariaLabel={t('notification.special')} value={enabled} onChange={onChange} />
        </div>
        <div className="mp-set-row flex-wrap gap-2">
          <div className="mp-set-row-left">
            <span className="mp-set-row-label">{t('radiantCatch.style')}</span>
            <p className="text-xs text-text-secondary">{t('radiantCatch.island')}</p>
          </div>
          <div className="mp-segmented" role="group" aria-label={t('radiantCatch.style')}>
            {([false, true] as const).map(value => (
              <button key={String(value)} type="button" aria-pressed={whale === value}
                onClick={() => onStyleChange(value)}
                className={whale === value ? 'mp-segmented-item is-active' : 'mp-segmented-item'}>
                {t(value ? 'radiantCatch.whale' : 'radiantCatch.glow')}
              </button>
            ))}
          </div>
        </div>
        <div className="px-4 pb-3 space-y-2 text-xs text-text-secondary">
          {(!enabled || !automatic || targets) && <p>{t('notification.receivers', { names: enabled && automatic ? targets?.join(' · ') || t('notification.none') : t('notification.off') })}</p>}
          <div className="rounded-lg bg-bg-canvas p-3 leading-5">
            <span className="text-text-muted">{t('notificationReport.previewTitle')}</span>
            <div className="font-medium text-text-primary">{t('radiantCatch.notificationTitle', sample)}</div>
            <div>{t('radiantCatch.notificationFallback', sample)}</div>
          </div>
        </div>
        <p className="px-4 py-3 text-xs font-semibold border-t border-border">
          {t(intervals?.length ? 'notification.intervals' : 'notification.noTasks')}
        </p>
        {intervals}
      </div>
    </>
  );
}

export function SubscriptionLinks() {
  const { t } = useTranslation();
  const shell = useOptionalShell();
  return (
    <div className="mp-card">
      {(['subscriptions', 'priceSubscriptions'] as const).map(panel => {
        const title = t(`aggregator.${panel}.title`);
        return (
          <div key={panel} className="mp-set-row flex-wrap gap-2">
            <span className="mp-set-row-label">{title}</span>
            <button type="button" className="mp-btn mp-btn-sm" disabled={!shell}
              aria-label={t('notification.manage') + ' · ' + title}
              onClick={() => shell?.navigateRootPage('aggregator', panel)}>
              {t('notification.manage')}
            </button>
          </div>
        );
      })}
    </div>
  );
}
