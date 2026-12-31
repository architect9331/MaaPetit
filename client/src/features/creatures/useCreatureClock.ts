import { useEffect, useState } from 'react';
import { useAppStore } from '@/stores/appStore';
import { creatureSeasonAt } from '@/catalog/handbookCreatures';
import { creatureTimeOfDay } from './creatureTimeOfDay';

// 季节按本地日历，日夜按区服及当前实例的日照配置。
export function useCreatureClock(open: boolean) {
  const gameServer = useAppStore((state) => state.gameServer);
  const sunHours = useAppStore((state) => {
    const tasks = state.instances.find((instance) => instance.id === state.activeInstanceId)?.selectedTasks;
    for (const task of tasks ?? []) {
      const option = task.optionValues.InlandLakeFishing_SunHours ?? task.optionValues.TreeChopping_SunHours;
      if (option?.type === 'input') return option.values;
    }
  });
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!open) return;
    // Align updates with local midnight even when the handbook opened mid-minute.
    let timer: number;
    function refresh() {
      window.clearTimeout(timer);
      const ms = Date.now();
      setNow(ms);
      timer = window.setTimeout(refresh, 60_000 - ms % 60_000);
    }
    refresh();
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [open]);
  return { currentSeason: creatureSeasonAt(now), liveTime: creatureTimeOfDay(now, gameServer, sunHours) };
}
