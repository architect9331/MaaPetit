import { useTranslation } from 'react-i18next';
import { Clock } from 'lucide-react';
import clsx from 'clsx';
import type { ScheduleExecutionInfo } from '@/stores/types';

interface ScheduleButtonProps {
  enabledCount: number;
  scheduleExecution: ScheduleExecutionInfo | null;
  showPanel: boolean;
  onToggle: () => void;
  desktopHeaderMode?: boolean;
  nextScheduleLabel?: string | null;
}

export function ScheduleButton({
  enabledCount,
  scheduleExecution,
  showPanel,
  onToggle,
  desktopHeaderMode = false,
  nextScheduleLabel = null,
}: ScheduleButtonProps) {
  const { t } = useTranslation();

  // 格式化开始时间
  const formatStartTime = (timestamp: number) => {
    const date = new Date(timestamp);
    return date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  };

  return (
    <div className="relative">
      <button
        type="button"
        data-schedule-trigger="true"
        onClick={onToggle}
        className={clsx(
          desktopHeaderMode
            ? clsx(
                'mp-btn mp-btn-sm relative',
                scheduleExecution && '!bg-success !text-white !border-transparent',
                !scheduleExecution &&
                  showPanel &&
                  '!border-accent !bg-[var(--mp-accent-soft)] !text-accent',
              )
            : clsx(
                'flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm transition-colors relative',
                scheduleExecution
                  ? 'bg-success text-white'
                  : showPanel
                    ? 'bg-accent text-on-accent'
                    : 'text-text-secondary hover:bg-bg-hover hover:text-text-primary',
              ),
        )}
        title={
          scheduleExecution
            ? t('schedule.executingPolicy', { name: scheduleExecution.policyName })
            : t('schedule.title')
        }
      >
        <Clock className={clsx('w-3.5 h-3.5 shrink-0', scheduleExecution && 'animate-pulse')} />
        {desktopHeaderMode ? (
          <span className="tabular-nums hidden @[420px]:inline sm:inline">
            {nextScheduleLabel || t('schedule.button')}
          </span>
        ) : (
          <span className="hidden sm:inline">{t('schedule.button')}</span>
        )}
        {/* 启用数量徽章 */}
        {enabledCount > 0 && !showPanel && !scheduleExecution && (
          <span className="absolute -top-1.5 -right-1.5 min-w-[16px] h-[16px] px-1 flex items-center justify-center bg-accent text-on-accent text-[10px] font-semibold rounded-full tabular-nums">
            {enabledCount}
          </span>
        )}
      </button>

      {/* 定时执行状态气泡 */}
      {scheduleExecution && !showPanel && (
        <div
          className={clsx(
            'absolute left-1/2 -translate-x-1/2 z-30',
            desktopHeaderMode ? 'top-full mt-2' : 'bottom-full mb-2',
            'px-3 py-2 rounded-lg shadow-lg',
            'bg-success text-white text-xs whitespace-nowrap',
            'animate-fade-in',
          )}
        >
          <div className="font-medium">
            {t('schedule.executingPolicy', { name: scheduleExecution.policyName })}
          </div>
          <div className="opacity-80 mt-0.5">
            {t('schedule.startedAt', {
              time: formatStartTime(scheduleExecution.startTime),
            })}
          </div>
          {/* 气泡箭头 */}
          <div
            className={clsx(
              'absolute left-1/2 -translate-x-1/2 border-4 border-transparent',
              desktopHeaderMode ? 'bottom-full border-b-success' : 'top-full border-t-success',
            )}
          />
        </div>
      )}
    </div>
  );
}
