import { useAccountStateStore } from '@/stores/accountStateStore';
import { useIntegrityStore } from '@/stores/integrityStore';
import { useWindowPinSync } from '@/hooks/useWindowPinSync';
import { monitorExploration, useExplorationStore } from '@/services/explorationService';
import { bindRuntimeStateResync } from '@/services/taskRuntimeSync';
import { monitorIdleRelease } from '@/services/idleReleaseService';
import { useEffect, useRef } from 'react';
import { usePriceAlertChecks } from '@/flows/priceAlerts';
import { useShoppingReminderChecks } from '@/flows/shoppingReminders';
import { useAppStore } from '@/stores/appStore';
import * as wsService from '@/services/wsService';
import { cleanupExpiredLogs, trimLogBudgets } from '@/services/logRetention';
import { isTauri } from '@/utils/windowUtils';
import type { AppBindings } from './useAppBindings';

export function useRuntimeMonitors(bindings: AppBindings) {
  const { loadingState } = bindings;
  const logRetentionDays = useAppStore((state) => state.logRetentionDays);
  const anyInstanceRunning = useAppStore((state) => state.instances.some((instance) => instance.isRunning));
  const explorationEnabled = useExplorationStore((state) => state.enabled);
  const anyAutomationActive = anyInstanceRunning || explorationEnabled;
  const wasAutomationActiveRef = useRef(false);
  useEffect(() => {
    const refresh = () => void useAccountStateStore.getState().refresh().catch(() => {});
    refresh();
    const timer = window.setInterval(refresh, 10000);
    window.addEventListener("focus", refresh);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", refresh); };
  }, []);
  useEffect(() => monitorExploration(), []);
  useEffect(() => monitorIdleRelease(), []);
  useEffect(() => {
    if (isTauri() || loadingState !== 'success') return;
    wsService.connect();
    return wsService.disconnect;
  }, [loadingState]);
  useEffect(() => {
    if (loadingState !== 'success') return;
    return bindRuntimeStateResync({
      isDesktop: isTauri(),
      ensureWsConnected: wsService.ensureConnected,
      subscribeWsStatus: wsService.onConnectionStatus,
    });
  }, [loadingState]);
  useEffect(() => {
    if (loadingState !== 'success') return;
    const stop = useIntegrityStore.getState().initListener();
    void useIntegrityStore.getState().refresh();
    return stop;
  }, [loadingState]);
  useWindowPinSync(loadingState === 'success');
  useEffect(() => {
    if (loadingState !== 'success' || !isTauri()) return;
    const runLogMaintenance = async () => {
      await cleanupExpiredLogs();
      await trimLogBudgets();
    };
    void runLogMaintenance();
    const timer = window.setInterval(() => { void runLogMaintenance(); }, 20 * 60 * 1000);
    return () => window.clearInterval(timer);
  }, [loadingState, logRetentionDays]);
  useEffect(() => {
    const wasActive = wasAutomationActiveRef.current;
    wasAutomationActiveRef.current = anyAutomationActive;
    if (wasActive && !anyAutomationActive && loadingState === 'success' && isTauri()) {
      void trimLogBudgets();
    }
  }, [anyAutomationActive, loadingState]);
  // What the player waits for on 聚合站
  useShoppingReminderChecks();
  usePriceAlertChecks();
}
