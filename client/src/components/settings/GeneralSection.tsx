import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle } from 'lucide-react';

import { useAppStore } from '@/stores/appStore';
import { isTelemetryBlockedByBuild } from '@/services/telemetryService';
import { defaultAddTaskPanelHeight, defaultWindowSize } from '@/types/config';
import { isTauri } from '@/utils/paths';
import { SwitchButton } from '@/components/FormControls';
import { DesktopOnlyWrapper } from '@/components/ui/DesktopOnlyWrapper';
import { SelectDropdown } from '@/components/ui/SelectDropdown';
import type { LanguagePreference } from '@/i18n';

const LANGUAGE_OPTIONS: ReadonlyArray<{ value: LanguagePreference; label: string }> = [
  { value: 'system', label: '跟随系统' },
  { value: 'zh-CN', label: '简体中文' },
  { value: 'zh-TW', label: '繁體中文' },
  { value: 'en-US', label: 'English' },
  { value: 'ja-JP', label: '日本語' },
  { value: 'ko-KR', label: '한국어' },
];

export function GeneralSection() {
  const { t } = useTranslation();
  const {
    language,
    setLanguage,
    showOptionPreview,
    setShowOptionPreview,
    confirmBeforeDelete,
    setConfirmBeforeDelete,
    minimizeToTray,
    setMinimizeToTray,
    setRightPanelWidth,
    setRightPanelCollapsed,
    setAddTaskPanelHeight,
    instances,
    autoStartInstanceId,
    setAutoStartInstanceId,
    autoRunOnLaunch,
    setAutoRunOnLaunch,
    autoStartRemovedInstanceName,
    autoClearLogsOnLaunch,
    setAutoClearLogsOnLaunch,
    helpImproveSoftware,
    helpImproveRouteTelemetry,
    helpImproveCoastalSamples,
    runResultWebhook,
    setRunResultWebhook,
    setHelpImproveSoftware,
    setHelpImproveRouteTelemetry,
    setHelpImproveCoastalSamples,
    projectInterface,
  } = useAppStore();

  const telemetryBlocked = isTelemetryBlockedByBuild(projectInterface);
  const [autoStartEnabled, setAutoStartEnabled] = useState(false);
  const [autoStartLoading, setAutoStartLoading] = useState(false);
  const isWindowsRef = useRef(false);

  useEffect(() => {
    if (!isTauri()) return;
    import('@tauri-apps/api/core').then(({ invoke: tauriInvoke }) => {
      tauriInvoke<string>('get_os')
        .then((os) => {
          isWindowsRef.current = os === 'windows';
          if (isWindowsRef.current) {
            tauriInvoke<boolean>('autostart_is_enabled', { suffix: projectInterface?.name })
              .then(setAutoStartEnabled)
              .catch(() => {});
          } else {
            import('@tauri-apps/plugin-autostart').then(({ isEnabled }) => {
              isEnabled()
                .then(setAutoStartEnabled)
                .catch(() => {});
            });
          }
        })
        .catch(() => {});
    });
  }, [projectInterface?.name]);

  const handleAutoStartToggle = useCallback(
    async (enabled: boolean) => {
      if (!isTauri()) return;
      setAutoStartLoading(true);
      try {
        if (isWindowsRef.current) {
          const { invoke } = await import('@tauri-apps/api/core');
          await invoke(enabled ? 'autostart_enable' : 'autostart_disable', {
            suffix: projectInterface?.name,
          });
        } else {
          const { enable, disable } = await import('@tauri-apps/plugin-autostart');
          if (enabled) await enable();
          else await disable();
        }
        setAutoStartEnabled(enabled);
      } catch {
        // 恢复原状
      } finally {
        setAutoStartLoading(false);
      }
    },
    [projectInterface?.name],
  );

  const handleResetWindowLayout = useCallback(async () => {
    if (!isTauri()) return;
    try {
      const { getCurrentWindow } = await import('@tauri-apps/api/window');
      const { LogicalSize } = await import('@tauri-apps/api/dpi');
      const currentWindow = getCurrentWindow();
      await currentWindow.setSize(
        new LogicalSize(defaultWindowSize.width, defaultWindowSize.height),
      );
      await currentWindow.center();
      useAppStore.getState().setWindowPosition(undefined);
      setRightPanelWidth(320);
      setRightPanelCollapsed(false);
      setAddTaskPanelHeight(defaultAddTaskPanelHeight);
    } catch {
      // ignore
    }
  }, [setRightPanelWidth, setRightPanelCollapsed, setAddTaskPanelHeight]);

  return (
    <section id="section-general" className="space-y-6 scroll-mt-4">
      {/* Group 1: 语言、启动与窗口 (05c) */}
      <div className="space-y-1">
        <h2 className="text-[15px] font-semibold text-text-primary pb-1">语言、启动与窗口</h2>

        <div className="mp-s-row">
          <div className="min-w-0">
            <div className="mp-s-label">{t('settings.language')}</div>
            <p className="mp-s-desc">支持跟随系统 / 简中 / 繁中 / English / 日本語 / 한국어</p>
          </div>
          <div className="mp-s-ctrl">
            <SelectDropdown
              value={language}
              onChange={(val) => setLanguage(val as LanguagePreference)}
              ariaLabel={t('settings.language')}
              className="w-44"
              triggerClassName="!h-8"
              minMenuWidth={176}
              options={LANGUAGE_OPTIONS.map((opt) => ({
                value: opt.value,
                label: opt.value === 'system' ? t('settings.languageSystem', opt.label) : opt.label,
              }))}
            />
          </div>
        </div>

        <DesktopOnlyWrapper>
          <div>
            <div className="mp-s-row">
              <div className="min-w-0">
                <div className="mp-s-label">开机自动启动与关闭托盘</div>
                <p className="mp-s-desc">
                  {t('settings.autoStartHint')} · {t('settings.minimizeToTrayHint')}
                </p>
              </div>
              <div className="mp-s-ctrl flex-wrap gap-3">
                {isTauri() && (
                  <span className="inline-flex items-center gap-1.5 text-xs text-text-secondary">
                    <span>开机自启</span>
                    <SwitchButton
                      value={autoStartEnabled}
                      onChange={handleAutoStartToggle}
                      disabled={autoStartLoading}
                    />
                  </span>
                )}
                <span className="inline-flex items-center gap-1.5 text-xs text-text-secondary">
                  <span>最小化托盘</span>
                  <SwitchButton value={minimizeToTray} onChange={(v) => setMinimizeToTray(v)} />
                </span>
              </div>
            </div>

            <div className="mp-s-row">
              <div className="min-w-0">
                <div className="mp-s-label">{t('settings.autoStartInstance')}</div>
                <p className="mp-s-desc">{t('settings.autoStartInstanceHint')}</p>
                {autoStartRemovedInstanceName && (
                  <div className="mt-1.5 inline-flex items-center gap-1.5 rounded-[6px] bg-error/10 px-2 py-1 text-xs text-error">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      {t('settings.autoStartInstanceRemoved', {
                        name: autoStartRemovedInstanceName,
                      })}
                    </span>
                  </div>
                )}
              </div>
              <div className="mp-s-ctrl flex-wrap gap-2.5">
                <SelectDropdown
                  value={autoStartInstanceId ?? ''}
                  onChange={(val) => setAutoStartInstanceId(val || undefined)}
                  ariaLabel={t('settings.autoStartInstance')}
                  placeholder={t('settings.autoStartInstanceNone')}
                  className="min-w-[144px]"
                  triggerClassName="!h-8"
                  minMenuWidth={180}
                  options={[
                    { value: '', label: t('settings.autoStartInstanceNone') },
                    ...instances.map((inst) => ({
                      value: inst.id,
                      label: inst.name,
                    })),
                  ]}
                />
                <span className="inline-flex items-center gap-1.5 text-xs text-text-secondary">
                  <span>手动启动也执行</span>
                  <SwitchButton
                    value={autoRunOnLaunch}
                    onChange={(v) => setAutoRunOnLaunch(v)}
                    disabled={!autoStartInstanceId}
                  />
                </span>
              </div>
            </div>

            {isTauri() && (
              <div className="mp-s-row">
                <div className="min-w-0">
                  <div className="mp-s-label">{t('settings.resetWindowLayout')}</div>
                  <p className="mp-s-desc">{t('settings.resetWindowLayoutHint')}</p>
                </div>
                <div className="mp-s-ctrl">
                  <button
                    type="button"
                    onClick={handleResetWindowLayout}
                    className="mp-btn mp-btn-sm"
                  >
                    {t('common.reset')}
                  </button>
                </div>
              </div>
            )}
          </div>
        </DesktopOnlyWrapper>
      </div>

      {/* Group 2: 任务列表与日志 */}
      <div className="space-y-1">
        <h2 className="text-[15px] font-semibold text-text-primary pb-1">任务列表与日志</h2>

        <div className="mp-s-row">
          <div className="min-w-0">
            <div className="mp-s-label">{t('settings.showOptionPreview')}</div>
            <p className="mp-s-desc">{t('settings.showOptionPreviewHint')}</p>
          </div>
          <div className="mp-s-ctrl">
            <SwitchButton value={showOptionPreview} onChange={(v) => setShowOptionPreview(v)} />
          </div>
        </div>

        <div className="mp-s-row">
          <div className="min-w-0">
            <div className="mp-s-label">删除操作与前端日志</div>
            <p className="mp-s-desc">磁盘日志保留天数与自动清理可在「设置 › 高级」中调整</p>
          </div>
          <div className="mp-s-ctrl flex-wrap gap-3">
            <span className="inline-flex items-center gap-1.5 text-xs text-text-secondary">
              <span>删除二次确认</span>
              <SwitchButton
                value={confirmBeforeDelete}
                onChange={(v) => setConfirmBeforeDelete(v)}
              />
            </span>
            <span className="inline-flex items-center gap-1.5 text-xs text-text-secondary">
              <span>启动清空日志</span>
              <SwitchButton
                value={autoClearLogsOnLaunch}
                onChange={(v) => setAutoClearLogsOnLaunch(v)}
              />
            </span>
          </div>
        </div>
      </div>

      {/* Group 3: 运行结果推送与帮助改进软件 */}
      <div className="space-y-1">
        <h2 className="text-[15px] font-semibold text-text-primary pb-1">
          运行结果推送与帮助改进软件
        </h2>

        {isTauri() && (
          <div className="mp-s-row">
            <div className="min-w-0">
              <label htmlFor="run-result-webhook" className="mp-s-label block">
                {t('extraSettings.runResultWebhook')}
              </label>
              <p className="mp-s-desc">{t('extraSettings.runResultWebhookHint')}</p>
            </div>
            <div className="mp-s-ctrl">
              <input
                id="run-result-webhook"
                type="url"
                value={runResultWebhook}
                onChange={(event) => setRunResultWebhook(event.target.value)}
                placeholder="https://"
                className="mp-input !h-8 w-56 sm:w-64"
              />
            </div>
          </div>
        )}

        <div className="mp-s-row">
          <div className="min-w-0">
            <div className="mp-s-label">{t('settings.helpImproveSoftware')}</div>
            {telemetryBlocked && (
              <p className="mp-s-desc">{t('settings.helpImproveSoftwareDisabledHint')}</p>
            )}
          </div>
          <div className="mp-s-ctrl flex-wrap gap-3">
            <span
              className="inline-flex items-center gap-1.5 text-xs text-text-secondary"
              title={t('settings.helpImproveDiagnosticsHint')}
            >
              <span>{t('settings.helpImproveDiagnostics')}</span>
              <SwitchButton
                value={telemetryBlocked ? false : helpImproveSoftware}
                disabled={telemetryBlocked}
                onChange={(v) => setHelpImproveSoftware(v)}
              />
            </span>
            <span
              className="inline-flex items-center gap-1.5 text-xs text-text-secondary"
              title={t('settings.helpImproveRouteTelemetryHint')}
            >
              <span>{t('settings.helpImproveRouteTelemetry')}</span>
              <SwitchButton
                value={telemetryBlocked ? false : helpImproveRouteTelemetry}
                disabled={telemetryBlocked}
                onChange={(v) => setHelpImproveRouteTelemetry(v)}
              />
            </span>
            <span
              className="inline-flex items-center gap-1.5 text-xs text-text-secondary"
              title={t('settings.helpImproveCoastalSamplesHint')}
            >
              <span>{t('settings.helpImproveCoastalSamples')}</span>
              <SwitchButton
                value={telemetryBlocked ? false : helpImproveCoastalSamples}
                disabled={telemetryBlocked}
                onChange={(v) => setHelpImproveCoastalSamples(v)}
              />
            </span>
          </div>
        </div>
      </div>
    </section>
  );
}
