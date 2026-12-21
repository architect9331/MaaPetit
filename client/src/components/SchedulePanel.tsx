import { FloatingScroll } from './ui/FloatingScroll';
import { DisclosureChevron } from '@/components/ui/Disclosure';
import { useState, useCallback, useEffect, useRef, type CSSProperties, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Clock,
  Plus,
  X,
  Trash2,
  ToggleLeft,
  ToggleRight,
} from 'lucide-react';
import { useAppStore } from '@/stores/appStore';
import { useShallow } from 'zustand/react/shallow';
import type { SchedulePolicy } from '@/types/interface';
import clsx from 'clsx';
import { ConfirmDialog } from './ConfirmDialog';
import { SegmentedButton } from './ui/Segmented';
import { DialogFrame } from './ui/DialogFrame';
import { ModalPortal } from './ui/Modal';
import { SwitchButton } from './FormControls';
import { useIsMobile } from '@/hooks/useIsMobile';
import { ScheduleReset } from './ScheduleReset';
import { resolveSchedulePanel, type SchedulePanelTarget } from './toolbar/schedule';
import { SelectDropdown, isTargetInsideOwnedSelectMenu } from './ui/SelectDropdown';
import { MobileSheet } from './shell/MobileSheet';

const generateId = () => Math.random().toString(36).substring(2, 9);

function formatPolicyWeekdays(
  weekdays: number[],
  weekdayLabels: string[],
  t: (k: string) => string,
  language: string,
): string {
  if (weekdays.length === 0) return t('schedule.noWeekdays');
  if (weekdays.length === 7) return t('schedule.everyday');
  if (weekdays.length === 5 && [1, 2, 3, 4, 5].every((d) => weekdays.includes(d))) {
    return t('schedule.weekdaysMonToFri');
  }
  const sep = language.toLowerCase().startsWith('zh') ? '、' : ', ';
  return weekdays.map((d) => weekdayLabels[d]).join(sep);
}

function formatPolicyTimes(times: string[], t: (k: string) => string): string {
  if (times.length === 0) return t('schedule.noTimes');
  if (times.length <= 3) return times.join(', ');
  return `${times.length} ${t('schedule.timesSelected')}`;
}

function WeekdayPicker({ value, onChange }: { value: number[]; onChange: (days: number[]) => void }) {
  const { t } = useTranslation();
  const weekdayLabels = t('schedule.weekdays', { returnObjects: true }) as string[];
  const shortWeekdayLabels = [
    t('schedule.shortWeekday0'),
    t('schedule.shortWeekday1'),
    t('schedule.shortWeekday2'),
    t('schedule.shortWeekday3'),
    t('schedule.shortWeekday4'),
    t('schedule.shortWeekday5'),
    t('schedule.shortWeekday6'),
  ];
  const all = value.length === 7;
  return (
    <div className="mp-weekdays">
      <div className="mp-segmented" role="group" aria-label={t('schedule.repeatDays')}>
        <SegmentedButton active={all} onClick={() => onChange(all ? [] : [0, 1, 2, 3, 4, 5, 6])}>
          {t('schedule.everyday')}
        </SegmentedButton>
        {[1, 2, 3, 4, 5, 6, 0].map((day) => {
          const active = value.includes(day);
          return (
            <SegmentedButton
              key={day}
              active={active}
              aria-label={weekdayLabels[day]}
              data-mp-tooltip={weekdayLabels[day]}
              onClick={() => onChange(active ? value.filter(d => d !== day) : [...value, day].sort((a, b) => a - b))}
            >
              {shortWeekdayLabels[day]}
            </SegmentedButton>
          );
        })}
      </div>
    </div>
  );
}

const hours = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0'));
const minutes = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, '0'));

function ScheduleTimes({ times, onChange }: { times: string[]; onChange: (times: string[]) => void }) {
  const { t } = useTranslation();
  const taken = new Set(times);
  const addTime = () => {
    // Prefer whole hours starting at 08:00, then fill unused minutes.
    for (const minute of minutes) {
      for (let i = 0; i < 24; i++) {
        const time = hours[(8 + i) % 24] + ':' + minute;
        if (!taken.has(time)) {
          onChange([...times, time]);
          return;
        }
      }
    }
  };

  return (
    <div className="mp-s-row">
      <div>
        <div className="mp-s-label">{t('schedule.startTime')}</div>
        <p className="mp-s-desc">{t('schedule.localTimeHint')}</p>
      </div>
      <div className="mp-s-times">
        {times.map((time, index) => {
          const [hour, minute] = time.split(':');
          const segment = (label: string, value: string, values: string[], format: (v: string) => string) => (
            <SelectDropdown
              ariaLabel={label}
              value={value}
              compactTrigger={{ content: value }}
              options={values.map((v) => ({ value: v, label: v, disabled: v !== value && taken.has(format(v)) }))}
              minMenuWidth={80}
              maxMenuHeight={224}
              onChange={(v) => onChange(times.map((tm, i) => i === index ? format(v) : tm))}
            />
          );
          return (
            <div key={index} role="group" aria-label={time} className="mp-time-picker">
              {segment(t('schedule.hour'), hour, hours, (v) => v + ':' + minute)}
              <span aria-hidden>:</span>
              {segment(t('schedule.minute'), minute, minutes, (v) => hour + ':' + v)}
              <button
                type="button"
                className="mp-chip-close grid size-6 place-items-center rounded-md text-text-muted hover:bg-bg-hover hover:text-text-primary"
                onClick={() => onChange(times.filter((_, i) => i !== index))}
                aria-label={t('common.delete') + ' ' + time}
              >
                <X className="size-3.5" />
              </button>
            </div>
          );
        })}
        <button type="button" onClick={addTime} disabled={taken.size >= 1440} className="mp-btn mp-btn-sm">
          <Plus className="size-3.5" />
          {t('schedule.addTime')}
        </button>
      </div>
    </div>
  );
}

/** Artideck 02d lightweight desktop quick-toggle popover for ScheduleButton */
export function ScheduleQuickPopover({
  instanceId,
  anchorRef,
  onClose,
  onEditPolicy,
  onAddPolicy,
}: {
  instanceId: string;
  anchorRef?: RefObject<HTMLElement | null>;
  onClose: () => void;
  onEditPolicy: (policyId: string) => void;
  onAddPolicy: () => void;
}) {
  const { t, i18n } = useTranslation();
  const isMobile = useIsMobile();
  const { instances, updateInstance } = useAppStore();
  const popoverRef = useRef<HTMLDivElement>(null);
  const [positionStyle, setPositionStyle] = useState<CSSProperties>({ top: 56, right: 16 });

  const instance = instances.find((i) => i.id === instanceId);
  const policies = instance?.schedulePolicies || [];
  const anyEnabled = policies.some((p) => p.enabled);
  const weekdayLabels = t('schedule.weekdays', { returnObjects: true }) as string[];

  useEffect(() => {
    if (isMobile) return;
    const updatePosition = () => {
      const rect = anchorRef?.current?.getBoundingClientRect();
      if (!rect) return;
      const right = Math.max(12, Math.round(window.innerWidth - rect.right));
      setPositionStyle({ top: Math.round(rect.bottom + 8), right });
    };
    updatePosition();
    window.addEventListener('resize', updatePosition);
    return () => window.removeEventListener('resize', updatePosition);
  }, [anchorRef, isMobile]);

  useEffect(() => {
    if (isMobile) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && popoverRef.current?.contains(target)) return;
      if (isTargetInsideOwnedSelectMenu('schedule', target)) return;
      if (target?.closest?.('[data-schedule-trigger="true"]')) return;
      onClose();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [onClose, isMobile]);

  const handleToggleAll = (nextEnabled: boolean) => {
    if (policies.length === 0) return;
    updateInstance(instanceId, {
      schedulePolicies: policies.map((p) => ({ ...p, enabled: nextEnabled })),
    });
  };

  const handleTogglePolicy = (policyId: string, nextEnabled: boolean) => {
    updateInstance(instanceId, {
      schedulePolicies: policies.map((p) =>
        p.id === policyId ? { ...p, enabled: nextEnabled } : p,
      ),
    });
  };

  const policiesList = (
    <FloatingScroll
      frameClassName={isMobile ? 'shrink' : 'max-h-[260px]'}
      className="divide-y divide-border"
    >
      {policies.length === 0 ? (
        <div className="px-4 py-6 text-center text-xs text-text-muted">
          {t('schedule.noPolicies')}
        </div>
      ) : (
        policies.map((policy) => (
          <div
            key={policy.id}
            className={clsx(
              'flex items-center gap-2 py-1.5 hover:bg-bg-hover/70 transition-colors',
              isMobile ? 'pl-2 pr-4' : 'pl-3 pr-5',
            )}
          >
            <button
              type="button"
              onClick={() => onEditPolicy(policy.id)}
              className="min-w-0 flex-1 text-left px-2 py-1.5 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <div className="text-reading font-medium text-text-primary truncate">
                {policy.name}
              </div>
              <div className="text-body text-text-muted truncate mt-0.5 tabular-nums">
                {formatPolicyWeekdays(policy.weekdays, weekdayLabels, t, i18n.language)} ·{' '}
                {formatPolicyTimes(policy.times, t)}
              </div>
            </button>
            <SwitchButton
              value={policy.enabled}
              ariaLabel={policy.name}
              onChange={(v) => handleTogglePolicy(policy.id, v)}
            />
          </div>
        ))
      )}
    </FloatingScroll>
  );

  const footerBar = (
    <div className="flex items-center px-3 py-1.5">
      <button
        type="button"
        onClick={onAddPolicy}
        className="inline-flex h-8 items-center gap-1 rounded-md px-2 text-reading font-medium text-accent hover:bg-bg-hover transition-colors"
      >
        <Plus className="w-3.5 h-3.5" />
        <span>{t('schedule.addPolicyBtn')}</span>
      </button>
    </div>
  );

  if (isMobile) {
    return (
      <MobileSheet
        open
        onClose={onClose}
        title={t('schedule.title')}
        headerRight={
          <SwitchButton
            value={anyEnabled}
            ariaLabel={t('schedule.title')}
            disabled={policies.length === 0}
            onChange={handleToggleAll}
          />
        }
        maxHeight="75dvh"
      >
        <ScheduleReset />
        {policiesList}
        {footerBar}
      </MobileSheet>
    );
  }

  return (
    <ModalPortal>
      <div
        ref={popoverRef}
        role="dialog"
        aria-label={t('schedule.title')}
        style={positionStyle}
        className="mxu-overlay-surface fixed z-[145] w-[376px] max-w-[calc(100vw-24px)] max-h-[calc(100dvh-80px)] rounded-xl bg-bg-elevated shadow-[var(--mp-shadow-popover)] overflow-y-auto"
      >
        <ScheduleReset />
        <div className="flex items-center justify-between gap-3 px-5 pt-4 pb-2">
          <span className="text-reading font-semibold text-text-primary">{t('schedule.title')}</span>
          <SwitchButton
            value={anyEnabled}
            ariaLabel={t('schedule.title')}
            disabled={policies.length === 0}
            onChange={handleToggleAll}
          />
        </div>

        {policies.length > 0 && policiesList}

        {/* Bottom add policy footer */}
        {footerBar}
      </div>
    </ModalPortal>
  );
}

interface SchedulePanelProps {
  target: SchedulePanelTarget;
  onClose: () => void;
}

/** Artideck 02e single-policy hairline edit modal */
function SinglePolicyEditorModal({ target, onClose }: SchedulePanelProps) {
  const { t } = useTranslation();
  const { getActiveInstance, updateInstance, confirmBeforeDelete } = useAppStore();
  const instance = getActiveInstance();
  const panel = resolveSchedulePanel(instance, target);
  const existing = panel?.existing;

  const [defaults] = useState(() => ({
    name: `${t('schedule.defaultPolicyName')} ${(panel?.policies.length ?? 0) + 1}`,
    weekdays: [1, 2, 3, 4, 5],
    times: ['06:15'],
  }));
  // Only locally edited fields override updates synced while the dialog is open.
  const [edits, setEdits] = useState<Partial<typeof defaults>>({});
  const edit = (patch: Partial<typeof defaults>) => setEdits(prev => ({ ...prev, ...patch }));
  const { name, weekdays, times } = { ...(existing ?? defaults), ...edits };
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  if (!panel) return null;

  const handleSave = () => {
    // A sync can remove the target while the editor or its confirmation is open.
    const current = resolveSchedulePanel(getActiveInstance(), target);
    if (!current) return onClose();
    const { policies, existing } = current;
    const latest = existing ?? defaults;
    const nextPolicy: SchedulePolicy = {
      id: existing ? existing.id : generateId(),
      name: edits.name === undefined ? latest.name : edits.name.trim() || t('schedule.defaultPolicyName'),
      enabled: existing?.enabled ?? true,
      weekdays: edits.weekdays ?? latest.weekdays,
      times: edits.times ? [...edits.times].sort() : latest.times,
    };
    const nextList = existing
      ? policies.map((p) => (p.id === existing.id ? nextPolicy : p))
      : [...policies, nextPolicy];
    updateInstance(target.instanceId, { schedulePolicies: nextList });
    onClose();
  };

  const performDelete = () => {
    const current = resolveSchedulePanel(getActiveInstance(), target);
    if (!current?.existing) return onClose();
    updateInstance(target.instanceId, {
      schedulePolicies: current.policies.filter((p) => p.id !== target.editingPolicyId),
    });
    onClose();
  };

  return (
    <>
      <DialogFrame
        open
        onClose={onClose}
        width={540}
        closeLabel={t('common.close')}
        title={existing ? t('schedule.editPolicyTitle') : t('schedule.addPolicyTitle')}
        description={t('schedule.dialogDesc', { name: instance?.name || '' })}
        footer={
          <>
            {existing && (
              <button
                type="button"
                onClick={() => {
                  if (confirmBeforeDelete) setShowDeleteConfirm(true);
                  else performDelete();
                }}
                className="mp-btn mp-btn-sm mp-btn-ghost mr-auto hover:text-error"
                aria-label={t('schedule.deletePolicyBtn')}
                data-mp-tooltip={t('schedule.deletePolicyBtn')}
              >
                <Trash2 aria-hidden className="size-4" />
              </button>
            )}
            <button type="button" onClick={onClose} className="mp-btn mp-btn-sm">
              {t('common.cancel')}
            </button>
            <button
              type="button"
              onClick={handleSave}
              className="mp-btn mp-btn-sm mp-btn-primary"
            >
              {t('schedule.savePolicyBtn')}
            </button>
          </>
        }
      >
        <div className="mp-schedule-form">
          {/* 策略名称 */}
          <div className="mp-s-row">
            <label htmlFor="schedule-policy-name" className="mp-s-label">
              {t('schedule.policyName')}
            </label>
            <div className="mp-s-ctrl">
              <input
                id="schedule-policy-name"
                type="text"
                value={name}
                onChange={(e) => edit({ name: e.target.value })}
                className="mp-input mp-control-sm w-full"
              />
            </div>
          </div>

          {/* 重复日期 */}
          <div className="mp-s-row">
            <div className="mp-s-label">{t('schedule.repeatDays')}</div>
            <WeekdayPicker value={weekdays} onChange={(weekdays) => edit({ weekdays })} />
          </div>

          <ScheduleTimes times={times} onChange={(times) => edit({ times })} />
        </div>
      </DialogFrame>

      <ConfirmDialog
        open={showDeleteConfirm}
        title={t('schedule.deletePolicyTitle')}
        message={t('schedule.deletePolicyConfirm', { name })}
        cancelText={t('common.cancel')}
        confirmText={t('common.confirm')}
        destructive
        onCancel={() => setShowDeleteConfirm(false)}
        onConfirm={() => {
          setShowDeleteConfirm(false);
          performDelete();
        }}
      />
    </>
  );
}

/** 策略卡片组件（移动端全列表模式） */
function PolicyCard({
  policy,
  onUpdate,
  onDelete,
  isExpanded,
  onToggleExpand,
}: {
  policy: SchedulePolicy;
  onUpdate: (updates: Partial<SchedulePolicy>) => void;
  onDelete: () => void;
  isExpanded: boolean;
  onToggleExpand: () => void;
}) {
  const { t, i18n } = useTranslation();
  const confirmBeforeDelete = useAppStore((state) => state.confirmBeforeDelete);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const weekdayLabels = t('schedule.weekdays', { returnObjects: true }) as string[];

  return (
    <div
      className={clsx(
        'bg-bg-secondary rounded-lg border border-border overflow-hidden',
        !policy.enabled && 'opacity-60',
      )}
    >
      <div className="flex items-center gap-2 p-3">
        <div className="flex-1 min-w-0">
          <span className="text-sm font-medium text-text-primary truncate block">{policy.name}</span>
        </div>
        <button
          onClick={() => onUpdate({ enabled: !policy.enabled })}
          className="p-1 rounded-lg hover:bg-bg-hover"
          data-mp-tooltip={policy.enabled ? t('schedule.disable') : t('schedule.enable')}
        >
          {policy.enabled ? (
            <ToggleRight className="w-5 h-5 text-accent" />
          ) : (
            <ToggleLeft className="w-5 h-5 text-text-muted" />
          )}
        </button>
        <button aria-expanded={isExpanded} aria-label={policy.name} onClick={onToggleExpand} className="p-1 rounded-lg hover:bg-bg-hover">
          <DisclosureChevron expanded={isExpanded} />
        </button>
        <button
          onClick={() => {
            if (confirmBeforeDelete) setShowDeleteConfirm(true);
            else onDelete();
          }}
          className="p-1 rounded-lg hover:bg-error/10 text-text-muted hover:text-error"
          data-mp-tooltip={t('schedule.deletePolicyBtn')}
          aria-label={t('schedule.deletePolicyBtn')}
        >
          <Trash2 className="w-4 h-4" />
        </button>
      </div>

      {isExpanded ? (
        <div className="border-t border-border bg-bg-tertiary p-3 space-y-3">
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-text-secondary">
              {t('schedule.policyName')}
            </label>
            <input
              type="text"
              value={policy.name}
              onChange={(e) => onUpdate({ name: e.target.value })}
              className="mp-input mp-control-sm w-full"
            />
          </div>
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-text-secondary">
              {t('schedule.repeatDays')}
            </label>
            <WeekdayPicker value={policy.weekdays} onChange={(weekdays) => onUpdate({ weekdays })} />
          </div>
          <div className="mp-schedule-form">
            <ScheduleTimes times={policy.times} onChange={(times) => onUpdate({ times: times.sort() })} />
          </div>
        </div>
      ) : (
        <div className="px-3 pb-2">
          <p className="text-xs text-text-muted truncate">
            {formatPolicyWeekdays(policy.weekdays, weekdayLabels, t, i18n.language)} ·{' '}
            {formatPolicyTimes(policy.times, t)}
          </p>
        </div>
      )}

      <ConfirmDialog
        open={showDeleteConfirm}
        title={t('schedule.deletePolicyTitle')}
        message={t('schedule.deletePolicyConfirm', { name: policy.name })}
        cancelText={t('common.cancel')}
        confirmText={t('common.confirm')}
        destructive
        onCancel={() => setShowDeleteConfirm(false)}
        onConfirm={() => {
          setShowDeleteConfirm(false);
          onDelete();
        }}
      />
    </div>
  );
}

function SchedulePolicyListModal({
  instanceId,
  onClose,
}: {
  instanceId: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { instance, updateInstance } = useAppStore(
    useShallow((state) => ({
      instance: state.instances.find((i) => i.id === instanceId) || null,
      updateInstance: state.updateInstance,
    })),
  );
  const [expandedPolicyId, setExpandedPolicyId] = useState<string | null>(null);
  const policies = instance?.schedulePolicies || [];
  const anyEnabled = policies.some((p) => p.enabled);

  const handleAddPolicy = useCallback(() => {
    const newPolicy: SchedulePolicy = {
      id: generateId(),
      name: `${t('schedule.defaultPolicyName')} ${policies.length + 1}`,
      enabled: true,
      weekdays: [1, 2, 3, 4, 5],
      times: ['08:00'],
    };
    updateInstance(instanceId, { schedulePolicies: [...policies, newPolicy] });
    setExpandedPolicyId(newPolicy.id);
  }, [instanceId, policies, t, updateInstance]);

  const handleUpdatePolicy = useCallback(
    (policyId: string, updates: Partial<SchedulePolicy>) => {
      updateInstance(instanceId, {
        schedulePolicies: policies.map((p) => (p.id === policyId ? { ...p, ...updates } : p)),
      });
    },
    [instanceId, policies, updateInstance],
  );

  const handleDeletePolicy = useCallback(
    (policyId: string) => {
      updateInstance(instanceId, {
        schedulePolicies: policies.filter((p) => p.id !== policyId),
      });
      if (expandedPolicyId === policyId) setExpandedPolicyId(null);
    },
    [instanceId, policies, expandedPolicyId, updateInstance],
  );

  const handleToggleAll = useCallback(() => {
    if (policies.length === 0) return;
    updateInstance(instanceId, {
      schedulePolicies: policies.map((p) => ({ ...p, enabled: !anyEnabled })),
    });
  }, [anyEnabled, instanceId, policies, updateInstance]);

  return (
    <DialogFrame
      open
      onClose={onClose}
      width={520}
      closeLabel={t('common.close')}
      title={
        <span className="inline-flex items-center gap-2">
          <Clock className="w-4 h-4 text-accent shrink-0" />
          <span>{t('schedule.title')}</span>
        </span>
      }
      description={t('schedule.hint')}
      footer={
        <>
          <button
            type="button"
            onClick={handleToggleAll}
            disabled={policies.length === 0}
            className="mp-btn mp-btn-sm mr-auto"
          >
            {anyEnabled ? (
              <ToggleRight className="w-4 h-4 text-accent" />
            ) : (
              <ToggleLeft className="w-4 h-4 text-text-muted" />
            )}
            <span>{anyEnabled ? t('schedule.disableAll') : t('schedule.enableAll')}</span>
          </button>
          <button type="button" onClick={handleAddPolicy} className="mp-btn mp-btn-sm">
            <Plus className="w-3.5 h-3.5" />
            <span>{t('schedule.addPolicy')}</span>
          </button>
          <button type="button" onClick={onClose} className="mp-btn mp-btn-sm mp-btn-primary">
            {t('common.close')}
          </button>
        </>
      }
    >
      <div className="space-y-2.5">
        {policies.length === 0 ? (
          <div className="text-center py-8">
            <Clock className="w-8 h-8 text-text-muted mx-auto mb-2" />
            <p className="text-sm text-text-muted">{t('schedule.noPolicies')}</p>
            <p className="text-xs text-text-muted mt-1">{t('schedule.noPoliciesHint')}</p>
          </div>
        ) : (
          policies.map((policy) => (
            <PolicyCard
              key={policy.id}
              policy={policy}
              onUpdate={(updates) => handleUpdatePolicy(policy.id, updates)}
              onDelete={() => handleDeletePolicy(policy.id)}
              isExpanded={expandedPolicyId === policy.id}
              onToggleExpand={() =>
                setExpandedPolicyId(expandedPolicyId === policy.id ? null : policy.id)
              }
            />
          ))
        )}
      </div>
    </DialogFrame>
  );
}

export function SchedulePanel({ target, onClose }: SchedulePanelProps) {
  if (target.editingPolicyId !== undefined) {
    return <SinglePolicyEditorModal target={target} onClose={onClose} />;
  }
  return <SchedulePolicyListModal instanceId={target.instanceId} onClose={onClose} />;
}
