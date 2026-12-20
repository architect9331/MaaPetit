import { useTranslation } from 'react-i18next';
import { uiLanguage } from '@/i18n';
import { Clock } from 'lucide-react';
import clsx from 'clsx';
import { Button } from '@/components/ui/Button';
import type { ScheduleExecutionInfo } from '@/stores/types';

interface ScheduleButtonProps {
  enabledCount: number;
  scheduleExecution: ScheduleExecutionInfo | null;
  showPanel: boolean;
  onToggle: () => void;
  desktopHeaderMode?: boolean;
  compactIconOnly?: boolean;
  nextScheduleLabel?: string | null;
}

export function ScheduleButton({
  enabledCount,
  scheduleExecution,
  showPanel,
  onToggle,
  desktopHeaderMode = false,
  compactIconOnly = false,
  nextScheduleLabel = null,
}: ScheduleButtonProps) {
  const { t } = useTranslation();

  // 格式化开始时间
  const formatStartTime = (timestamp: number) => {
    const date = new Date(timestamp);
    return date.toLocaleTimeString(uiLanguage(), { hour: '2-digit', minute: '2-digit' });
  };

  const titleText = scheduleExecution
    ? t('schedule.executingPolicy', { name: scheduleExecution.policyName })
    : nextScheduleLabel
      ? `${t('schedule.title')} · ${nextScheduleLabel} (${t('schedule.timeZoneHint')})`
      : t('schedule.title');

  const compactAriaLabel = [
    titleText,
    enabledCount > 0 && !scheduleExecution ? `(${enabledCount})` : null,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div className="relative">
      <Button
        variant="quiet"
        data-schedule-trigger="true"
        icon={
          <Clock
            className={clsx('w-3.5 h-3.5 shrink-0', scheduleExecution && 'animate-pulse')}
          />
        }
        iconOnly={desktopHeaderMode && compactIconOnly}
        collapseLabel={desktopHeaderMode && !compactIconOnly}
        ariaLabel={compactIconOnly ? compactAriaLabel : undefined}
        aria-expanded={showPanel}
        tooltip={titleText}
        onClick={onToggle}
        className={clsx(
          desktopHeaderMode
            ? clsx(
                scheduleExecution && '!bg-success !text-on-success',
                !scheduleExecution &&
                  showPanel &&
                  '!bg-[var(--mp-accent-soft)] !text-accent',
              )
            : clsx(
                scheduleExecution
                  ? '!bg-success !text-on-success'
                  : showPanel && '!bg-accent !text-on-accent',
              ),
        )}
        trailing={
          enabledCount > 0 && !showPanel && !scheduleExecution ? (
            <span
              aria-hidden={compactIconOnly ? true : undefined}
              className="absolute -top-1.5 -right-1.5 min-w-[16px] h-[16px] px-1 flex items-center justify-center bg-cta-bg text-cta-text text-micro font-semibold rounded-full tabular-nums"
            >
              {enabledCount}
            </span>
          ) : undefined
        }
      >
        <span className="tabular-nums">{nextScheduleLabel || t('schedule.button')}</span>
      </Button>

      {/* 定时执行状态气泡（移动端紧凑图标模式不显示悬浮气泡，避免窄屏裁切） */}
      {!compactIconOnly && scheduleExecution && !showPanel && (
        <div
          className={clsx(
            'absolute left-1/2 -translate-x-1/2 z-30',
            desktopHeaderMode ? 'top-full mt-2' : 'bottom-full mb-2',
            'px-3 py-2 rounded-lg shadow-lg',
            'bg-success text-on-success text-xs whitespace-nowrap',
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
