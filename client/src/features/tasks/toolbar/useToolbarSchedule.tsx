import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useIsMobile } from '@/hooks/useIsMobile';
import { SchedulePanel, ScheduleQuickPopover } from '@/features/tasks/SchedulePanel';
import type { Instance } from '@/types/interface';
import { ScheduleButton } from './ScheduleButton';
import type { ScheduleExecutionInfo } from '@/stores/types';
import { computeNextScheduleLabel, resolveSchedulePanel, type SchedulePanelTarget } from './schedule';

export function useToolbarSchedule(
  instance: Instance | null,
  scheduleExecution: ScheduleExecutionInfo | null,
  desktopHeaderMode: boolean,
) {
  const [panel, setPanel] = useState<SchedulePanelTarget | null>(null);
  const showSchedulePanel = panel !== null && resolveSchedulePanel(instance, panel) !== null;
  useEffect(() => {
    if (panel && !showSchedulePanel) setPanel(null);
  }, [panel, showSchedulePanel]);
  const [showSchedulePopover, setShowSchedulePopover] = useState(false);
  const isMobile = useIsMobile();
  const prevIsMobileRef = useRef(isMobile);
  const closeSchedulePopover = useCallback(() => {
    setShowSchedulePopover(false);
  }, []);

  useEffect(() => {
    if (prevIsMobileRef.current === isMobile) return;
    prevIsMobileRef.current = isMobile;
    setShowSchedulePopover(false);
  }, [isMobile]);
  const scheduleAnchorRef = useRef<HTMLDivElement>(null);

  const enabledPolicies = instance?.schedulePolicies?.filter((p) => p.enabled) || [];
  const [scheduleClockTick, setScheduleClockTick] = useState(0);
  useEffect(() => {
    if (enabledPolicies.length === 0) return;
    const timer = window.setInterval(() => setScheduleClockTick((n) => n + 1), 30_000);
    return () => window.clearInterval(timer);
  }, [enabledPolicies.length]);
  const nextScheduleLabel = useMemo(
    () => computeNextScheduleLabel(enabledPolicies, new Date()),
    [enabledPolicies, scheduleClockTick],
  );

  const editPolicy = (policyId: string | null) => {
    if (!instance) return;
    closeSchedulePopover();
    setPanel({ instanceId: instance.id, editingPolicyId: policyId });
  };

  const quickPopover = desktopHeaderMode && showSchedulePopover && instance && (
    <ScheduleQuickPopover
      instanceId={instance.id}
      anchorRef={isMobile ? undefined : scheduleAnchorRef}
      onClose={closeSchedulePopover}
      onEditPolicy={editPolicy}
      onAddPolicy={() => editPolicy(null)}
    />
  );

  const scheduleButton = desktopHeaderMode ? (
    <ScheduleButton
      desktopHeaderMode
      compactIconOnly={isMobile || !nextScheduleLabel || !!scheduleExecution}
      nextScheduleLabel={nextScheduleLabel}
      enabledCount={enabledPolicies.length}
      scheduleExecution={scheduleExecution}
      showPanel={showSchedulePopover || showSchedulePanel}
      onToggle={() => setShowSchedulePopover((v) => !v)}
    />
  ) : (
    <ScheduleButton
      enabledCount={enabledPolicies.length}
      scheduleExecution={scheduleExecution}
      showPanel={showSchedulePanel}
      onToggle={() => setPanel(instance && !showSchedulePanel ? { instanceId: instance.id } : null)}
    />
  );

  // Keep mobile sheets and the editor mounted outside the toolbar portal.
  const scheduleDialogs = (
    <>
      {isMobile && quickPopover}

      {/* 定时执行面板 */}
      {showSchedulePanel && panel && <SchedulePanel target={panel} onClose={() => setPanel(null)} />}
    </>
  );

  return {
    isMobile,
    scheduleDialogs,
    scheduleControl: desktopHeaderMode && !isMobile ? (
      <div ref={scheduleAnchorRef} className="relative">
        {scheduleButton}
        {quickPopover}
      </div>
    ) : scheduleButton,
  };
}
