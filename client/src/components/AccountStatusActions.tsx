import { useEffect, useState } from 'react';
import clsx from 'clsx';
import {
  Clock,
  Fish,
  Hand,
  MessageSquareMore,
  Store,
  Utensils,
} from 'lucide-react';
import {
  cropMarketWindowInfo,
  nextDailyResetCountdown,
  petitServerDayKey,
} from '@/stores/accountStateStore';
import { useAppStore } from '@/stores/appStore';
import {
  explorationStatusLabels,
  setExplorationEnabled,
  useExplorationStore,
} from '@/services/explorationService';
import { explorationFeatures, type ExplorationFeature } from '@/types/exploration';
import { isTauri } from '@/utils/paths';
import { SwitchTrack } from './ui/SwitchTrack';

export interface AccountStatusActionsProps {
  compact?: boolean;
}

export function AccountStatusActions({ compact = false }: AccountStatusActionsProps) {
  const rawDialogueHotkey = useAppStore((state) => state.hotkeys?.toggleDialogue || 'F9');
  const explorationSettings = useAppStore((state) => state.explorationSettings);
  const dialogueHotkey =
    rawDialogueHotkey === 'MouseX1'
      ? '侧键1'
      : rawDialogueHotkey === 'MouseX2'
        ? '侧键2'
        : rawDialogueHotkey === 'MouseMiddle'
          ? '中键'
          : rawDialogueHotkey;
  const { enabled: assistEnabled, status: assistStatus, error: assistError } = useExplorationStore();
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30000);
    return () => window.clearInterval(timer);
  }, []);

  const dayKey = petitServerDayKey(now);
  const resetCountdown = nextDailyResetCountdown(now);
  const market = cropMarketWindowInfo(now);

  const dialogueActive = assistEnabled && !!explorationSettings.AssistDialogue;
  const pickupActive = assistEnabled && !!explorationSettings.AssistPickup;
  const fishingActive = assistEnabled && !!explorationSettings.AssistFishing;
  const autoEatActive = assistEnabled && !!explorationSettings.AssistAutoEat;

  const handleToggleFeature = (feature: ExplorationFeature, next: boolean) => {
    const store = useAppStore.getState();
    const currentlyRunning = useExplorationStore.getState().enabled;
    const otherActive = explorationFeatures.some(
      ({ key }) => key !== feature && currentlyRunning && !!store.explorationSettings[key],
    );
    store.setExplorationFeature(feature, next);
    if (!next && !otherActive) {
      setExplorationEnabled(false);
    } else if (next) {
      if (!currentlyRunning) {
        for (const { key } of explorationFeatures) {
          if (key !== feature) store.setExplorationFeature(key, false);
        }
      }
      setExplorationEnabled(true);
    }
  };

  if (compact) {
    return (
      <div className="flex items-center gap-1.5 px-1">
        <span
          className="inline-flex items-center gap-1 rounded-md border border-border bg-bg-secondary px-2 py-0.5 text-[11px] text-text-secondary tabular-nums"
          title={`游戏日 ${dayKey}（06:00 重置），距下次日切 ${resetCountdown}`}
        >
          <Clock className="h-3 w-3 text-accent" />
          日切 {resetCountdown}
        </span>
        {isTauri() && (
          <>
            <button
              type="button"
              onClick={() => handleToggleFeature('AssistDialogue', !dialogueActive)}
              className={clsx(
                'inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors',
                dialogueActive
                  ? assistStatus === 'error'
                    ? 'border-warning/50 bg-warning/15 text-warning hover:bg-warning/25'
                    : 'border-accent/50 bg-accent/15 text-accent hover:bg-accent/25'
                  : 'border-border bg-bg-secondary text-text-primary hover:bg-bg-hover',
              )}
              title={
                assistError ||
                `常驻自动对话（${explorationStatusLabels[assistStatus]}，快捷键 ${dialogueHotkey}）`
              }
            >
              <MessageSquareMore className="h-3 w-3" />
              {dialogueActive ? '自动对话·开' : '自动对话'}
            </button>
            <button
              type="button"
              onClick={() => handleToggleFeature('AssistPickup', !pickupActive)}
              className={clsx(
                'inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors',
                pickupActive
                  ? assistStatus === 'error'
                    ? 'border-warning/50 bg-warning/15 text-warning hover:bg-warning/25'
                    : 'border-accent/50 bg-accent/15 text-accent hover:bg-accent/25'
                  : 'border-border bg-bg-secondary text-text-primary hover:bg-bg-hover',
              )}
              title={assistError || '常驻自动拾取（遇到 [F] 拾取 / 采集 / 收获 自动按 F）'}
            >
              <Hand className="h-3 w-3" />
              {pickupActive ? '自动拾取·开' : '自动拾取'}
            </button>
            <button
              type="button"
              onClick={() => handleToggleFeature('AssistFishing', !fishingActive)}
              className={clsx(
                'inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors',
                fishingActive
                  ? assistStatus === 'error'
                    ? 'border-warning/50 bg-warning/15 text-warning hover:bg-warning/25'
                    : 'border-accent/50 bg-accent/15 text-accent hover:bg-accent/25'
                  : 'border-border bg-bg-secondary text-text-primary hover:bg-bg-hover',
              )}
              title={assistError || '常驻自动提竿（手动抛竿后，咬钩自动长按收线 + 红线自动松手）'}
            >
              <Fish className="h-3 w-3" />
              {fishingActive ? '自动提竿·开' : '自动提竿'}
            </button>
            <button
              type="button"
              onClick={() => handleToggleFeature('AssistAutoEat', !autoEatActive)}
              className={clsx(
                'inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors',
                autoEatActive
                  ? assistStatus === 'error'
                    ? 'border-warning/50 bg-warning/15 text-warning hover:bg-warning/25'
                    : 'border-accent/50 bg-accent/15 text-accent hover:bg-accent/25'
                  : 'border-border bg-bg-secondary text-text-primary hover:bg-bg-hover',
              )}
              title={assistError || '常驻自动吃食物（饥饿值为 0 且已配置快捷食物时自动按 Z 进食）'}
            >
              <Utensils className="h-3 w-3" />
              {autoEatActive ? '自动吃食·开' : '自动吃食'}
            </button>
          </>
        )}
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-border bg-bg-secondary p-3 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <span className="text-xs font-semibold text-text-primary">星布谷地 · 快捷辅助</span>
            <span className="rounded bg-accent/12 px-1.5 py-0.5 text-[10px] font-medium text-accent tabular-nums">
              {dayKey}
            </span>
          </div>
          <p className="mt-0.5 text-[11px] text-text-secondary tabular-nums">
            距下次 06:00 日切 {resetCountdown}
          </p>
        </div>
      </div>

      <div className="flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-bg-primary/60 px-2.5 py-1.5 text-[11px]">
        <span className="inline-flex items-center gap-1.5 text-text-secondary">
          <Store className="h-3.5 w-3.5 text-accent shrink-0" />
          <span>
            格连菜市：<strong className="font-medium text-text-primary">{market.label}</strong>
          </span>
        </span>
        <span className="text-text-muted tabular-nums">
          距 {market.nextLabel} {market.countdown}
        </span>
      </div>

      {isTauri() && (
        <div className="space-y-1.5">
          <label
            className={clsx(
              'flex cursor-pointer items-center justify-between gap-2 rounded-lg border px-2.5 py-2 transition-colors',
              dialogueActive
                ? assistStatus === 'error'
                  ? 'border-warning/50 bg-warning/10'
                  : 'border-accent/40 bg-accent/10'
                : 'border-border bg-bg-primary hover:bg-bg-hover/60',
            )}
            title={
              assistError ||
              '常驻检测对白推进图标自动按推进键，按选项策略处理对话分支，任务运行时自动让出窗口'
            }
          >
            <div className="min-w-0 flex items-center gap-2">
              <MessageSquareMore
                className={clsx(
                  'h-4 w-4 shrink-0',
                  dialogueActive
                    ? assistStatus === 'error'
                      ? 'text-warning'
                      : 'text-accent'
                    : 'text-text-secondary',
                )}
              />
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="text-xs font-medium text-text-primary">常驻自动对话</span>
                  <span className="rounded bg-bg-tertiary px-1 py-0.5 text-[10px] font-mono text-text-secondary">
                    {dialogueHotkey}
                  </span>
                  {dialogueActive && (
                    <span
                      className={clsx(
                        'rounded px-1.5 py-0.5 text-[10px] font-medium',
                        assistStatus === 'running'
                          ? 'bg-accent/15 text-accent'
                          : assistStatus === 'error'
                            ? 'bg-warning/15 text-warning'
                            : 'bg-bg-secondary text-text-muted',
                      )}
                    >
                      {explorationStatusLabels[assistStatus]}
                    </span>
                  )}
                </div>
                <p className="truncate text-[10px] text-text-muted">
                  {assistError || '对白中自动加速推进，按设置处理选项'}
                </p>
              </div>
            </div>
            <input
              type="checkbox"
              role="switch"
              className="peer sr-only"
              checked={dialogueActive}
              onChange={(event) => handleToggleFeature('AssistDialogue', event.target.checked)}
            />
            <SwitchTrack checked={dialogueActive} />
          </label>

          <label
            className={clsx(
              'flex cursor-pointer items-center justify-between gap-2 rounded-lg border px-2.5 py-2 transition-colors',
              pickupActive
                ? assistStatus === 'error'
                  ? 'border-warning/50 bg-warning/10'
                  : 'border-accent/40 bg-accent/10'
                : 'border-border bg-bg-primary hover:bg-bg-hover/60',
            )}
            title={
              assistError ||
              '跑图经过杂草、果实、掉落物弹出「[F] 拾取 / 采集 / 收获」时自动按交互键拾取，不会误触 NPC 对话'
            }
          >
            <div className="min-w-0 flex items-center gap-2">
              <Hand
                className={clsx(
                  'h-4 w-4 shrink-0',
                  pickupActive
                    ? assistStatus === 'error'
                      ? 'text-warning'
                      : 'text-accent'
                    : 'text-text-secondary',
                )}
              />
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="text-xs font-medium text-text-primary">常驻自动拾取</span>
                  {pickupActive && (
                    <span
                      className={clsx(
                        'rounded px-1.5 py-0.5 text-[10px] font-medium',
                        assistStatus === 'running'
                          ? 'bg-accent/15 text-accent'
                          : assistStatus === 'error'
                            ? 'bg-warning/15 text-warning'
                            : 'bg-bg-secondary text-text-muted',
                      )}
                    >
                      {explorationStatusLabels[assistStatus]}
                    </span>
                  )}
                </div>
                <p className="truncate text-[10px] text-text-muted">
                  识别「[F] 拾取 / 采集 / 收获」自动按 F，不误触 NPC
                </p>
              </div>
            </div>
            <input
              type="checkbox"
              role="switch"
              className="peer sr-only"
              checked={pickupActive}
              onChange={(event) => handleToggleFeature('AssistPickup', event.target.checked)}
            />
            <SwitchTrack checked={pickupActive} />
          </label>

          <label
            className={clsx(
              'flex cursor-pointer items-center justify-between gap-2 rounded-lg border px-2.5 py-2 transition-colors',
              fishingActive
                ? assistStatus === 'error'
                  ? 'border-warning/50 bg-warning/10'
                  : 'border-accent/40 bg-accent/10'
                : 'border-border bg-bg-primary hover:bg-bg-hover/60',
            )}
            title={
              assistError ||
              '手动抛竿后常驻监测咬钩图标，鱼上钩自动按住左键收线并在鱼线变红时松手防断线'
            }
          >
            <div className="min-w-0 flex items-center gap-2">
              <Fish
                className={clsx(
                  'h-4 w-4 shrink-0',
                  fishingActive
                    ? assistStatus === 'error'
                      ? 'text-warning'
                      : 'text-accent'
                    : 'text-text-secondary',
                )}
              />
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="text-xs font-medium text-text-primary">常驻自动提竿</span>
                  {fishingActive && (
                    <span
                      className={clsx(
                        'rounded px-1.5 py-0.5 text-[10px] font-medium',
                        assistStatus === 'running'
                          ? 'bg-accent/15 text-accent'
                          : assistStatus === 'error'
                            ? 'bg-warning/15 text-warning'
                            : 'bg-bg-secondary text-text-muted',
                      )}
                    >
                      {explorationStatusLabels[assistStatus]}
                    </span>
                  )}
                </div>
                <p className="truncate text-[10px] text-text-muted">
                  手动抛竿后咬钩自动收线，鱼线变红自动松手
                </p>
              </div>
            </div>
            <input
              type="checkbox"
              role="switch"
              className="peer sr-only"
              checked={fishingActive}
              onChange={(event) => handleToggleFeature('AssistFishing', event.target.checked)}
            />
            <SwitchTrack checked={fishingActive} />
          </label>

          <label
            className={clsx(
              'flex cursor-pointer items-center justify-between gap-2 rounded-lg border px-2.5 py-2 transition-colors',
              autoEatActive
                ? assistStatus === 'error'
                  ? 'border-warning/50 bg-warning/10'
                  : 'border-accent/40 bg-accent/10'
                : 'border-border bg-bg-primary hover:bg-bg-hover/60',
            )}
            title={
              assistError ||
              '饥饿值为 0 且快捷栏已配置食物时自动按 Z 吃食物，未配置食物时自动跳过'
            }
          >
            <div className="min-w-0 flex items-center gap-2">
              <Utensils
                className={clsx(
                  'h-4 w-4 shrink-0',
                  autoEatActive
                    ? assistStatus === 'error'
                      ? 'text-warning'
                      : 'text-accent'
                    : 'text-text-secondary',
                )}
              />
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="text-xs font-medium text-text-primary">常驻自动吃食物</span>
                  {autoEatActive && (
                    <span
                      className={clsx(
                        'rounded px-1.5 py-0.5 text-[10px] font-medium',
                        assistStatus === 'running'
                          ? 'bg-accent/15 text-accent'
                          : assistStatus === 'error'
                            ? 'bg-warning/15 text-warning'
                            : 'bg-bg-secondary text-text-muted',
                      )}
                    >
                      {explorationStatusLabels[assistStatus]}
                    </span>
                  )}
                </div>
                <p className="truncate text-[10px] text-text-muted">
                  饥饿值为 0 且已配食物时自动按 Z，空槽位自动跳过
                </p>
              </div>
            </div>
            <input
              type="checkbox"
              role="switch"
              className="peer sr-only"
              checked={autoEatActive}
              onChange={(event) => handleToggleFeature('AssistAutoEat', event.target.checked)}
            />
            <SwitchTrack checked={autoEatActive} />
          </label>
        </div>
      )}
    </div>
  );
}
