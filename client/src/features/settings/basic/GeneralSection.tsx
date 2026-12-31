import { useSettingMatch } from '@/features/settings/settingFilter';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle } from 'lucide-react';
import clsx from 'clsx';
import { useAppStore } from '@/stores/appStore';
import { useShallow } from 'zustand/react/shallow';
import { isTauri } from '@/utils/paths';
import { SwitchButton } from '@/components/ui/FormControls';
import { HelpTip } from '@/components/ui/HelpTip';
import { SelectDropdown } from '@/components/ui/SelectDropdown';
import { InteractionCard } from './InteractionCard';

const LANGUAGES = [
  { value: 'system', labelKey: 'settings.languageSystem' },
  { value: 'zh-CN', label: '简体中文' },
  { value: 'zh-TW', label: '繁體中文' },
  { value: 'en-US', label: 'English' },
  { value: 'ja-JP', label: '日本語' },
  { value: 'ko-KR', label: '한국어' },
  { value: 'vi-VN', label: 'Tiếng Việt' },
] as const;

export function GeneralSection() {
  const show = useSettingMatch();
  const { t } = useTranslation();
  const {
    language,
    setLanguage,
    multiAccountStats,
    setMultiAccountStats,
    minimizeToTray,
    setMinimizeToTray,
    instances,
    autoStartInstanceId,
    setAutoStartInstanceId,
    autoRunOnLaunch,
    setAutoRunOnLaunch,
    autoStartRemovedInstanceName,
    projectInterface,
  } = useAppStore(
    useShallow((state) => ({
      language: state.language,
      setLanguage: state.setLanguage,
      multiAccountStats: state.multiAccountStats,
      setMultiAccountStats: state.setMultiAccountStats,
      minimizeToTray: state.minimizeToTray,
      setMinimizeToTray: state.setMinimizeToTray,
      instances: state.instances,
      autoStartInstanceId: state.autoStartInstanceId,
      setAutoStartInstanceId: state.setAutoStartInstanceId,
      autoRunOnLaunch: state.autoRunOnLaunch,
      setAutoRunOnLaunch: state.setAutoRunOnLaunch,
      autoStartRemovedInstanceName: state.autoStartRemovedInstanceName,
      projectInterface: state.projectInterface,
    })),
  );
  // 开机自启动状态（直接从 Tauri 插件查询，不走 store）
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
          if (enabled) {
            await enable();
          } else {
            await disable();
          }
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

  // 构建下拉选项列表
  const dropdownOptions = [
    { value: '', label: t('settings.autoStartInstanceNone') },
    ...instances.map((inst) => ({ value: inst.id, label: inst.name })),
  ];

  const languageOptions = LANGUAGES.map((item) => ({
    value: item.value,
    label: 'labelKey' in item ? t(item.labelKey) : item.label,
  }));

  return (
    <section id="section-startup" className="space-y-4">
      <h2 className="text-base font-bold text-text-primary">{t('settings.nav.startup')}</h2>
      <div hidden={!show('settings.language', 'settings.multiAccountStats')} className="mp-card">
        <div hidden={!show('settings.language')} className="mp-set-row">
          <div className="mp-set-row-left">
            <div className="mp-set-row-label">{t('settings.language')}</div>
          </div>
          <div className="mp-set-row-right">
            <SelectDropdown
              ariaLabel={t('settings.language')}
              className="w-40 max-w-full"
              triggerClassName="mp-control-sm"
              value={language}
              options={languageOptions}
              onChange={(val) => {
                const option = LANGUAGES.find((item) => item.value === val);
                if (option) setLanguage(option.value);
              }}
            />
          </div>
        </div>
        <div hidden={!show('settings.multiAccountStats')} className="mp-set-row">
          <div className="mp-set-row-left">
            <div className="mp-set-row-label">
              <span>{t('settings.multiAccountStats')}</span>
              <HelpTip alwaysVisible content={t('settings.multiAccountStatsHint')} />
            </div>
          </div>
          <div className="mp-set-row-right">
            <SwitchButton
              value={multiAccountStats}
              onChange={(v) => setMultiAccountStats(v)}
              ariaLabel={t('settings.multiAccountStats')}
            />
          </div>
        </div>
      </div>
      <div hidden={!show('settings.autoStart', 'settings.autoStartInstance', 'settings.autoRunOnLaunch', 'settings.minimizeToTray')} className="mp-card">

        <div>
          {isTauri() && (
            <div hidden={!show('settings.autoStart')} className="mp-set-row">
              <div className="mp-set-row-left">
                <div className="mp-set-row-label">
                  <span>{t('settings.autoStart')}</span>
                  <HelpTip alwaysVisible content={t('settings.autoStartHint')} />
                </div>
              </div>
              <div className="mp-set-row-right">
                <SwitchButton
                  ariaLabel={t('settings.autoStart')}
                  value={autoStartEnabled}
                  onChange={handleAutoStartToggle}
                  disabled={autoStartLoading}
                />
              </div>
            </div>
          )}

          <div hidden={!show('settings.autoStartInstance')} className="mp-set-row">
            <div className="mp-set-row-left">
              <div className="mp-set-row-label">
                <span>{t('settings.autoStartInstance')}</span>
                <HelpTip alwaysVisible content={t('settings.autoStartInstanceHint')} />
              </div>
              {autoStartRemovedInstanceName && (
                <div className="flex items-center gap-1.5 mt-1 text-xs text-error">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    {t('settings.autoStartInstanceRemoved', {
                      name: autoStartRemovedInstanceName,
                    })}
                  </span>
                </div>
              )}
            </div>
            <div className="mp-set-row-right">
              <SelectDropdown
                ariaLabel={t('settings.autoStartInstance')}
                value={autoStartInstanceId ?? ''}
                onChange={(val) => setAutoStartInstanceId(val || undefined)}
                className="w-[180px]"
                triggerClassName="mp-control-sm"
                minMenuWidth={180}
                options={dropdownOptions}
              />
            </div>
          </div>

          <div hidden={!show('settings.autoRunOnLaunch')} className="mp-set-row !pl-8">
            <div className="mp-set-row-left">
              <div className={clsx('mp-set-row-label', !autoStartInstanceId && '!text-text-muted')}>
                <span>{t('settings.autoRunOnLaunch')}</span>
                <HelpTip alwaysVisible content={t('settings.autoRunOnLaunchHint')} />
              </div>
            </div>
            <div className="mp-set-row-right">
              <SwitchButton
                ariaLabel={t('settings.autoRunOnLaunch')}
                value={autoRunOnLaunch}
                onChange={(v) => setAutoRunOnLaunch(v)}
                disabled={!autoStartInstanceId}
              />
            </div>
          </div>

          {isTauri() && (
            <div hidden={!show('settings.minimizeToTray')} className="mp-set-row">
              <div className="mp-set-row-left">
                <div className="mp-set-row-label">
                  <span>{t('settings.minimizeToTray')}</span>
                  <HelpTip alwaysVisible content={t('settings.minimizeToTrayHint')} />
                </div>
              </div>
              <div className="mp-set-row-right">
                <SwitchButton ariaLabel={t('settings.minimizeToTray')} value={minimizeToTray} onChange={(v) => setMinimizeToTray(v)} />
              </div>
            </div>
          )}
        </div>
      </div>
      <InteractionCard />
    </section>
  );
}
