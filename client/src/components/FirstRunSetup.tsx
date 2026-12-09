import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertCircle,
  ArrowUpRight,
  Check,
  ChevronRight,
  Info,
  Loader2,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import clsx from 'clsx';
import { useAppStore } from '@/stores/appStore';
import { ModalPortal, useModalFocusTrap } from '@/components/ui/Modal';
import { SelectDropdown } from '@/components/ui/SelectDropdown';
import { ItemIcon } from '@/components/ui/ItemIcon';
import { GAME_ICONS } from '@/assets/gameIcons';
import { maaService } from '@/services/maaService';
import { buildDesktopWindowControllerConfig } from '@/utils/controller';
import {
  autoReconnectAttempted,
  startGlobalCallbackListener,
  waitForCtrlResult,
} from './connection';
import type { Win32Window } from '@/types/maa';

/** Raise this and the copy in App.tsx when the notice changes materially. */
const SETUP_VERSION = 1;
const REPO_URL = 'https://github.com/architect9331/MaaPetit';
const EMPTY_WINDOWS: Win32Window[] = [];

const TASK_GROUPS = [
  {
    id: 'daily',
    titleKey: 'firstRun.groupDailyTitle',
    detailKey: 'firstRun.groupDailyDetail',
    tasks: ['daily_routine', 'claim_mail', 'claim_events', 'claim_footprints', 'claim_encyclopedia'],
    primaryTask: 'daily_routine',
    bundledIcon: GAME_ICONS.gift,
    iconName: null as string | null,
    recommended: true,
  },
  {
    id: 'market',
    titleKey: 'firstRun.groupMarketTitle',
    detailKey: 'firstRun.groupMarketDetail',
    tasks: ['crop_market_check'],
    primaryTask: 'crop_market_check',
    bundledIcon: GAME_ICONS.wheat,
    iconName: '番茄' as string | null,
    recommended: false,
  },
  {
    id: 'fishing',
    titleKey: 'firstRun.groupFishingTitle',
    detailKey: 'firstRun.groupFishingDetail',
    tasks: ['fishing_spot'],
    primaryTask: 'fishing_spot',
    bundledIcon: GAME_ICONS.fish,
    iconName: null as string | null,
    recommended: false,
  },
  {
    id: 'cooking',
    titleKey: 'firstRun.groupCookingTitle',
    detailKey: 'firstRun.groupCookingDetail',
    tasks: ['auto_cook'],
    primaryTask: 'auto_cook',
    bundledIcon: GAME_ICONS.dish,
    iconName: null as string | null,
    recommended: false,
  },
] as const;

export function FirstRunSetup() {
  const { t } = useTranslation();
  const newUser = useAppStore((state) => !state.onboardingCompleted);
  const setSetupVersion = useAppStore((state) => state.setSetupVersion);
  const projectInterface = useAppStore((state) => state.projectInterface);
  const cachedWin32Windows = useAppStore((state) => state.cachedWin32Windows) ?? EMPTY_WINDOWS;
  const setCachedWin32Windows = useAppStore((state) => state.setCachedWin32Windows);
  const hdrCaptureMode = useAppStore((state) => state.hdrCaptureMode);
  const hdrBrightness = useAppStore((state) => state.hdrBrightness);

  const panelRef = useRef<HTMLDivElement>(null);
  const [step, setStep] = useState(0);
  const [accepted, setAccepted] = useState(false);
  const [groups, setGroups] = useState<Record<string, boolean>>({
    daily: true,
    market: true,
    fishing: false,
    cooking: false,
  });
  const [skipTaskSelection, setSkipTaskSelection] = useState(false);
  const [detectedWindows, setDetectedWindows] = useState<Win32Window[]>(() => cachedWin32Windows);
  const [selectedHandle, setSelectedHandle] = useState<number | null>(
    () => cachedWin32Windows[0]?.handle ?? null,
  );
  const [scanning, setScanning] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(null);
  const [logoError, setLogoError] = useState(false);

  useModalFocusTrap({ containerRef: panelRef, onEscape: () => {} });

  const win32Controller = useMemo(
    () => projectInterface?.controller?.find((c) => c.type === 'Win32'),
    [projectInterface],
  );

  const selectedWindow = useMemo(
    () => detectedWindows.find((w) => w.handle === selectedHandle) ?? null,
    [detectedWindows, selectedHandle],
  );

  const scanWindows = useCallback(async () => {
    setScanning(true);
    setConnectError(null);
    try {
      const windows = await maaService.findWin32Windows(
        win32Controller?.win32?.class_regex,
        win32Controller?.win32?.window_regex,
        true,
      );
      setDetectedWindows(windows);
      setCachedWin32Windows(windows);
      if (windows.length > 0) {
        setSelectedHandle((prev) =>
          prev && windows.some((w) => w.handle === prev) ? prev : windows[0].handle,
        );
      } else {
        setSelectedHandle(null);
      }
    } catch {
      // Keep cached or empty list when backend is unavailable (e.g. Web preview)
    } finally {
      setScanning(false);
    }
  }, [setCachedWin32Windows, win32Controller]);

  useEffect(() => {
    if (step === 2 && detectedWindows.length === 0) {
      void scanWindows();
    }
  }, [step, detectedWindows.length, scanWindows]);

  const finish = useCallback(
    (applyGoals = true) => {
      const state = useAppStore.getState();
      if (newUser && applyGoals && !skipTaskSelection) {
        const instance =
          state.instances.find((item) => item.id === state.activeInstanceId) ?? state.instances[0];
        if (instance) {
          for (const group of TASK_GROUPS) {
            const wantEnabled = Boolean(groups[group.id]);
            const existingMatches = instance.selectedTasks.filter((task) =>
              (group.tasks as readonly string[]).includes(task.taskName),
            );
            if (existingMatches.length > 0) {
              for (const task of existingMatches) {
                if (task.enabled !== wantEnabled) {
                  state.toggleTaskEnabled(instance.id, task.id);
                }
              }
            } else if (wantEnabled) {
              const taskDef = state.projectInterface?.task.find(
                (item) => item.name === group.primaryTask,
              );
              if (taskDef) {
                state.addTaskToInstance(instance.id, taskDef);
              }
            }
          }
        }
      }
      setSetupVersion(SETUP_VERSION);
    },
    [groups, newUser, setSetupVersion, skipTaskSelection],
  );

  const handleConnectAndStart = useCallback(async () => {
    const state = useAppStore.getState();
    const instance =
      state.instances.find((item) => item.id === state.activeInstanceId) ?? state.instances[0];

    if (!selectedWindow || !instance || !win32Controller) {
      finish(true);
      return;
    }

    setConnecting(true);
    setConnectError(null);
    const deviceName = selectedWindow.window_name || selectedWindow.class_name;
    // Prevent persistent ConnectionPanel from racing a duplicate auto-reconnect
    autoReconnectAttempted.add(instance.id);
    state.setSelectedController(instance.id, win32Controller.name);
    state.setInstanceConnectionStatus(instance.id, 'Connecting');

    try {
      try {
        await maaService.getVersion();
      } catch {
        await maaService.init();
      }
      await maaService.createInstance(instance.id).catch(() => {});

      const desktopConfig = buildDesktopWindowControllerConfig(
        win32Controller,
        selectedWindow.handle,
        { mode: hdrCaptureMode, brightness: hdrBrightness },
      );
      if (!desktopConfig) {
        throw new Error(t('controller.selectWindow'));
      }
      await startGlobalCallbackListener();
      const ctrlId = await maaService.connectController(instance.id, desktopConfig);
      state.registerCtrlIdName(instance.id, ctrlId, deviceName, 'window');
      const result = await waitForCtrlResult(ctrlId);
      if (result === 'succeeded') {
        state.setInstanceSavedDevice(instance.id, {
          ...instance.savedDevice,
          windowName: selectedWindow.window_name,
        });
        state.setInstanceConnectionStatus(instance.id, 'Connected');
        finish(true);
      } else {
        state.setInstanceConnectionStatus(instance.id, 'Disconnected');
        setConnectError(t('controller.connectionFailed'));
      }
    } catch (err) {
      state.setInstanceConnectionStatus(instance.id, 'Disconnected');
      setConnectError(err instanceof Error ? err.message : t('controller.connectionFailed'));
    } finally {
      setConnecting(false);
    }
  }, [finish, hdrBrightness, hdrCaptureMode, selectedWindow, t, win32Controller]);

  const openRepo = () => {
    void import('@tauri-apps/plugin-opener')
      .then(({ openUrl }) => openUrl(REPO_URL))
      .catch(() => {
        window.open(REPO_URL, '_blank', 'noopener,noreferrer');
      });
  };

  const stepLabels = newUser
    ? [
        t('firstRun.stepNotice'),
        t('firstRun.stepSelectTasks', '选择日常任务'),
        t('firstRun.stepConnectWindow', '检测并连接窗口'),
      ]
    : [t('firstRun.stepNotice')];

  const hdrStatusLabel =
    hdrCaptureMode === 'off'
      ? t('firstRun.hdrOff', '已关闭')
      : hdrCaptureMode === 'force'
        ? t('firstRun.hdrForce', '强制补偿')
        : t('firstRun.hdrAuto', '自动补偿');
  const hdrDescription =
    hdrCaptureMode === 'off'
      ? t('firstRun.hdrOffDesc', '当前未启用 HDR 亮度补偿；若系统开启了 HDR，可在「设置 › 游戏环境」调整')
      : hdrCaptureMode === 'force'
        ? t('firstRun.hdrForceDesc', '已强制开启 HDR 亮度补偿，若画面过亮可在「设置 › 游戏环境」调整')
        : t('firstRun.hdrAutoDesc', '已启用自动亮度补偿，若识别异常可在「设置 › 游戏环境」调整');
  const hdrIsWarn = hdrCaptureMode !== 'off';

  return (
    <ModalPortal>
      <div
        data-mp-blocking-modal="true"
        className="fixed inset-x-0 bottom-0 top-[var(--mp-titlebar-height,0px)] z-50 flex items-center justify-center p-4 sm:p-8"
        style={{ backgroundColor: 'var(--color-bg-panel)' }}
      >
        <div
          ref={panelRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby="first-run-title"
          className="mxu-overlay-surface flex flex-col w-full max-w-[680px] max-h-[calc(100vh-var(--mp-titlebar-height,0px)-32px)] rounded-[20px] border border-border bg-bg-primary shadow-2xl overflow-hidden"
        >
          <div className="flex-1 min-h-0 overflow-y-auto px-5 py-5 sm:px-[34px] sm:py-[28px] flex flex-col gap-[18px]">
            {/* Top Stepper */}
            <div className="flex items-center flex-wrap gap-x-3 gap-y-1.5 text-xs text-text-muted tabular-nums">
              {stepLabels.map((label, idx) => {
                const isDone = idx < step;
                const isActive = idx === step;
                return (
                  <div key={label} className="inline-flex items-center gap-3">
                    {idx > 0 && <ChevronRight className="w-3.5 h-3.5 text-text-muted/70" />}
                    <span
                      className={clsx(
                        'inline-flex items-center gap-1.5',
                        isActive && 'text-text-primary font-semibold',
                        isDone && 'text-text-secondary',
                      )}
                    >
                      <span
                        className={clsx(
                          'w-[18px] h-[18px] rounded-full text-[11px] inline-flex items-center justify-center border shrink-0',
                          isActive
                            ? 'bg-accent border-accent text-on-accent'
                            : isDone
                              ? 'bg-accent/12 border-accent text-accent'
                              : 'border-border-strong text-text-muted',
                        )}
                      >
                        {isDone ? <Check className="w-3 h-3" /> : idx + 1}
                      </span>
                      <span>{label}</span>
                    </span>
                  </div>
                );
              })}
            </div>

            {/* Step 1: Welcome & Notice (01a) */}
            {step === 0 && (
              <>
                <div
                  className="flex items-center justify-between gap-4 rounded-[16px] px-[22px] py-[18px] border"
                  style={{
                    background: 'var(--mp-hero-bg)',
                    borderColor: 'var(--mp-hero-border)',
                  }}
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div className="w-[54px] h-[54px] rounded-[14px] border-2 border-bg-secondary bg-bg-secondary shadow-sm overflow-hidden shrink-0 flex items-center justify-center">
                      {!logoError ? (
                        <img
                          src="/favicon.png"
                          alt="MaaPetit"
                          className="w-full h-full object-cover"
                          onError={() => setLogoError(true)}
                        />
                      ) : (
                        <Sparkles className="w-6 h-6 text-accent" />
                      )}
                    </div>
                    <div className="min-w-0">
                      <h1
                        id="first-run-title"
                        className="text-[22px] leading-tight font-semibold text-text-primary"
                      >
                        {t('firstRun.welcomeTitle', '欢迎使用 MaaPetit')}
                      </h1>
                      <p className="text-[13px] text-text-secondary mt-1 max-w-[380px]">
                        {t('firstRun.welcomeSubtitle', {
                          count: stepLabels.length,
                          defaultValue: `《星布谷地》桌面自动化与种植规划伴侣，完成 ${stepLabels.length} 步即可开始日常挂机。`,
                        })}
                      </p>
                    </div>
                  </div>
                  <img
                    src={GAME_ICONS.homeWorld}
                    alt=""
                    aria-hidden="true"
                    className="hidden sm:block w-[88px] h-[74px] object-contain shrink-0 select-none mp-sprite-shadow"
                  />
                </div>

                <div className="rounded-[12px] border border-border bg-bg-secondary px-[18px] py-4 flex flex-col gap-2 text-[13px] leading-5 text-text-secondary">
                  <div className="text-sm font-semibold text-text-primary flex items-center gap-2">
                    <span className="text-warning text-base leading-none">✦</span>
                    <span>
                      {t('firstRun.freeNoticeTitle')} · {t('firstRun.stepNotice')}
                    </span>
                  </div>
                  <p>1. {t('firstRun.freeNoticeBody')}</p>
                  <p>
                    2. {t('firstRun.freeNoticeMirrorNote')} {t('firstRun.disclaimerBody')}
                    <strong className="font-medium text-text-primary">
                      {t('firstRun.disclaimerRisk')}
                    </strong>
                  </p>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-1 text-xs">
                    <button
                      type="button"
                      onClick={openRepo}
                      className="inline-flex items-center gap-1 text-accent font-semibold hover:underline"
                    >
                      <span>{t('firstRun.githubRepo', 'GitHub 官方仓库')}</span>
                      <ArrowUpRight className="w-3.5 h-3.5" />
                    </button>
                    <span className="text-text-secondary font-medium tabular-nums">
                      {t('firstRun.qqGroup', '官方 QQ 群：1131051992 / 1139251633')}
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 pt-3.5 border-t border-border">
                  <label className="inline-flex items-center gap-2.5 cursor-pointer text-[13px] text-text-primary select-none">
                    <input
                      type="checkbox"
                      checked={accepted}
                      onChange={(e) => setAccepted(e.target.checked)}
                      className="h-4 w-4 rounded accent-[var(--color-accent)] cursor-pointer"
                    />
                    <span>{t('firstRun.acceptNotice')}</span>
                  </label>
                  <button
                    type="button"
                    disabled={!accepted}
                    onClick={() => (newUser ? setStep(1) : finish(false))}
                    className="mp-btn mp-btn-primary px-[22px] shrink-0"
                  >
                    {newUser ? t('firstRun.agreeContinue', '同意并继续') : t('firstRun.start')}
                  </button>
                </div>
              </>
            )}

            {/* Step 2: Select Daily Tasks (01b) */}
            {step === 1 && (
              <>
                <div>
                  <h1
                    id="first-run-title"
                    className="text-[22px] leading-tight font-semibold text-text-primary"
                  >
                    {t('firstRun.createQueueTitle', '创建第一个任务队列')}
                  </h1>
                  <p className="text-[13px] text-text-secondary mt-1">
                    {t('firstRun.goalsPrompt')}
                  </p>
                </div>

                <div className="flex flex-col gap-2">
                  {TASK_GROUPS.map((group) => {
                    const checked = Boolean(groups[group.id]);
                    const title = t(group.titleKey);
                    const detail = t(group.detailKey);
                    return (
                      <label
                        key={group.id}
                        className={clsx(
                          'flex items-center gap-3 rounded-[12px] border px-3.5 py-3 cursor-pointer transition-colors',
                          checked
                            ? 'border-[var(--color-accent)] bg-accent/[0.08]'
                            : 'border-border bg-bg-secondary hover:bg-bg-hover',
                        )}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            setSkipTaskSelection(false);
                            setGroups((current) => ({
                              ...current,
                              [group.id]: e.target.checked,
                            }));
                          }}
                          className="h-4 w-4 rounded accent-[var(--color-accent)] shrink-0 cursor-pointer"
                        />
                        <span
                          className={clsx(
                            'mp-medallion shrink-0',
                            checked && 'ring-1 ring-accent/30',
                          )}
                        >
                          {group.iconName ? (
                            <ItemIcon
                              name={group.iconName}
                              size={18}
                              fallback={
                                <img
                                  src={group.bundledIcon}
                                  alt=""
                                  aria-hidden="true"
                                  className="w-[18px] h-[18px] object-contain mp-sprite-shadow"
                                />
                              }
                            />
                          ) : (
                            <img
                              src={group.bundledIcon}
                              alt=""
                              aria-hidden="true"
                              className="w-[18px] h-[18px] object-contain mp-sprite-shadow"
                            />
                          )}
                        </span>
                        <div className="flex-1 min-w-0">
                          <div
                            className={clsx(
                              'text-sm text-text-primary truncate',
                              checked ? 'font-semibold' : 'font-medium',
                            )}
                          >
                            {title}
                          </div>
                          <div className="text-xs text-text-muted mt-0.5 line-clamp-1">
                            {detail}
                          </div>
                        </div>
                        {group.recommended && (
                          <span className="text-xs text-text-muted shrink-0">
                            {t('firstRun.recommended', '推荐')}
                          </span>
                        )}
                      </label>
                    );
                  })}
                </div>

                <div className="flex items-center justify-between gap-2 pt-3.5 border-t border-border">
                  <button
                    type="button"
                    onClick={() => setStep(0)}
                    className="mp-btn mp-btn-ghost"
                  >
                    {t('firstRun.prev')}
                  </button>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setSkipTaskSelection(true);
                        setStep(2);
                      }}
                      className="mp-btn mp-btn-ghost"
                    >
                      {t('firstRun.chooseLater', '稍后再选')}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSkipTaskSelection(false);
                        setStep(2);
                      }}
                      className="mp-btn mp-btn-primary px-[22px]"
                    >
                      {t('firstRun.next')}
                    </button>
                  </div>
                </div>
              </>
            )}

            {/* Step 3: Detect & Connect Window (01c) */}
            {step === 2 && (
              <>
                <div>
                  <h1
                    id="first-run-title"
                    className="text-[22px] leading-tight font-semibold text-text-primary"
                  >
                    {t('firstRun.connectTitle', '连接《星布谷地》窗口')}
                  </h1>
                  <p className="text-[13px] text-text-secondary mt-1">
                    {t('firstRun.connectSubtitle', '选择运行中的游戏窗口，进入主界面前核对权限与画面配置。')}
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  <SelectDropdown
                    align="start"
                    ariaLabel={t('controller.selectWindow')}
                    value={selectedHandle !== null ? String(selectedHandle) : ''}
                    placeholder={t(
                      'firstRun.noWindowDetected',
                      '未检测到运行中的游戏窗口（进入主界面后可随时连接）',
                    )}
                    disabled={connecting || detectedWindows.length === 0}
                    className="flex-1 min-w-0"
                    triggerClassName="!h-10 text-sm"
                    minMenuWidth={280}
                    options={detectedWindows.map((win) => ({
                      value: String(win.handle),
                      label: win.window_name
                        ? `${win.window_name}（${win.class_name}）`
                        : win.class_name,
                      description: win.window_name ? win.class_name : undefined,
                      leading: (
                        <span
                          aria-hidden="true"
                          className="inline-block w-2 h-2 rounded-full bg-success"
                        />
                      ),
                    }))}
                    onChange={(val) => {
                      const parsed = Number(val);
                      setSelectedHandle(val && Number.isFinite(parsed) ? parsed : null);
                      setConnectError(null);
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => void scanWindows()}
                    disabled={scanning || connecting}
                    title={t('firstRun.rescanWindows', '重新扫描窗口')}
                    aria-label={t('firstRun.rescanWindows', '重新扫描窗口')}
                    className="mp-btn w-10 h-10 !px-0 shrink-0 justify-center"
                  >
                    <RefreshCw className={clsx('w-4 h-4', scanning && 'animate-spin')} />
                  </button>
                </div>

                {connectError && (
                  <div className="flex items-start gap-2 rounded-[10px] border border-error/30 bg-error/10 px-3.5 py-2.5 text-xs text-error">
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span className="leading-5">{connectError}</span>
                  </div>
                )}

                <div className="rounded-[12px] border border-border bg-bg-secondary px-4 py-1 divide-y divide-border">
                  <div className="min-h-[54px] py-2.5 flex items-center gap-3">
                    <Info className="w-4 h-4 text-text-muted shrink-0" />
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-medium text-text-primary">
                        {t('firstRun.adminCheckTitle', '管理员权限')}
                      </div>
                      <div className="text-xs text-text-muted mt-0.5">
                        {t('firstRun.prepareItem3')}
                      </div>
                    </div>
                    <span className="text-xs text-text-muted shrink-0">
                      {t('firstRun.notDetected', '未检测')}
                    </span>
                  </div>

                  <div className="min-h-[54px] py-2.5 flex items-center gap-3">
                    <Info className="w-4 h-4 text-text-muted shrink-0" />
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-medium text-text-primary">
                        {t('firstRun.aspectCheckTitle', '窗口画面比例')}
                      </div>
                      <div className="text-xs text-text-muted mt-0.5">
                        {t('firstRun.prepareItem1')}
                      </div>
                    </div>
                    <span className="text-xs text-text-muted tabular-nums shrink-0">
                      {t('firstRun.notDetected', '未检测')}
                    </span>
                  </div>

                  <div className="min-h-[54px] py-2.5 flex items-center gap-3">
                    {hdrIsWarn ? (
                      <span className="w-2 h-2 rounded-full bg-warning shrink-0 mx-1" />
                    ) : (
                      <Check className="w-4 h-4 text-success shrink-0" />
                    )}
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-medium text-text-primary">
                        {t('firstRun.hdrCheckTitle', '系统 HDR 兼容')}
                      </div>
                      <div className="text-xs text-text-muted mt-0.5">{hdrDescription}</div>
                    </div>
                    <span
                      className={clsx(
                        'text-xs shrink-0',
                        hdrIsWarn ? 'text-warning font-medium' : 'text-text-muted',
                      )}
                    >
                      {hdrStatusLabel}
                    </span>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 pt-3.5 border-t border-border">
                  <button
                    type="button"
                    disabled={connecting}
                    onClick={() => setStep(1)}
                    className="mp-btn mp-btn-ghost"
                  >
                    {t('firstRun.prev')}
                  </button>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={connecting}
                      onClick={() => finish(true)}
                      className="mp-btn mp-btn-ghost"
                    >
                      {t('firstRun.connectLater', '稍后连接')}
                    </button>
                    <button
                      type="button"
                      disabled={connecting}
                      onClick={() => void handleConnectAndStart()}
                      className="mp-btn mp-btn-primary px-[22px]"
                    >
                      {connecting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      <span>
                        {connecting
                          ? t('controller.connecting')
                          : connectError
                            ? t('vcredist.retry', '重试')
                            : t('firstRun.start')}
                      </span>
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </ModalPortal>
  );
}
