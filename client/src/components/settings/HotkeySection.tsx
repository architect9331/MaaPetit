import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle } from 'lucide-react';
import { useAppStore } from '@/stores/appStore';
import { useShallow } from 'zustand/react/shallow';
import { SwitchButton, buildHotkeyCombo } from '@/components/FormControls';
import { DesktopOnlyWrapper } from '@/components/ui/DesktopOnlyWrapper';
import { KeycapButton } from '@/components/ui/KeycapButton';

type HotkeyField = 'startTasks' | 'stopTasks' | 'toggleDialogue';

export const DEFAULT_HOTKEYS: Record<HotkeyField, string> = {
  startTasks: 'F10',
  stopTasks: 'F11',
  toggleDialogue: 'F9',
};

const MOUSE_BUTTON_NAMES: Record<number, string> = {
  1: 'MouseMiddle',
  3: 'MouseX1',
  4: 'MouseX2',
};

export function HotkeySection() {
  const { t } = useTranslation();
  const { hotkeys, setHotkeys } = useAppStore(
    useShallow((state) => ({
      hotkeys: state.hotkeys,
      setHotkeys: state.setHotkeys,
    })),
  );
  const globalHotkeyError = useAppStore((state) => state.globalHotkeyError);
  const [recordingField, setRecordingField] = useState<HotkeyField | null>(null);

  const formatHotkeyDisplay = (value: string): string => {
    if (value === 'MouseMiddle') return t('mouseKey.middleFull');
    if (value === 'MouseX1') return t('mouseKey.x1Full');
    if (value === 'MouseX2') return t('mouseKey.x2Full');
    return value;
  };
  const toggleDialogueKey = hotkeys.toggleDialogue || DEFAULT_HOTKEYS.toggleDialogue;
  const hasConflict =
    hotkeys.startTasks === hotkeys.stopTasks ||
    toggleDialogueKey === hotkeys.startTasks ||
    toggleDialogueKey === hotkeys.stopTasks;

  useEffect(() => {
    if (!recordingField) return;
    document.documentElement.dataset.maapetitKeyCapture = 'active';

    const finishRecording = () => {
      document.documentElement.dataset.maapetitKeyCapture = String(Date.now() + 300);
      setRecordingField(null);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        finishRecording();
        return;
      }
      const combo = buildHotkeyCombo(e as unknown as Parameters<typeof buildHotkeyCombo>[0]);
      if (!combo) return;
      const latest = useAppStore.getState().hotkeys;
      setHotkeys({
        ...latest,
        [recordingField]: combo,
      });
      finishRecording();
    };

    const isTargetActiveKeycap = (target: EventTarget | null) =>
      target instanceof Element &&
      Boolean(target.closest(`[data-keycap-record-id="${recordingField}"]`));

    const onMouseDown = (e: MouseEvent) => {
      const onActiveKeycap = isTargetActiveKeycap(e.target);
      if (onActiveKeycap) {
        const mouseName = MOUSE_BUTTON_NAMES[e.button];
        if (mouseName) {
          e.preventDefault();
          e.stopPropagation();
          const latest = useAppStore.getState().hotkeys;
          setHotkeys({
            ...latest,
            [recordingField]: mouseName,
          });
          finishRecording();
        }
        return;
      }
      finishRecording();
    };

    const onAuxClick = (e: MouseEvent) => {
      if (isTargetActiveKeycap(e.target)) {
        e.preventDefault();
      }
    };

    const onWindowBlur = () => {
      finishRecording();
    };

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('mousedown', onMouseDown, true);
    window.addEventListener('auxclick', onAuxClick, true);
    window.addEventListener('blur', onWindowBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('mousedown', onMouseDown, true);
      window.removeEventListener('auxclick', onAuxClick, true);
      window.removeEventListener('blur', onWindowBlur);
      document.documentElement.dataset.maapetitKeyCapture = String(Date.now() + 300);
    };
  }, [recordingField, setHotkeys]);

  const rows: ReadonlyArray<{
    field: HotkeyField;
    label: string;
    desc: string;
    value: string;
  }> = [
    {
      field: 'startTasks',
      label: t('settings.hotkeysStartTasks'),
      desc: '启动当前选中实例的任务队列',
      value: hotkeys.startTasks || DEFAULT_HOTKEYS.startTasks,
    },
    {
      field: 'stopTasks',
      label: t('settings.hotkeysStopTasks'),
      desc: '立即停止当前实例正在执行的任务',
      value: hotkeys.stopTasks || DEFAULT_HOTKEYS.stopTasks,
    },
    {
      field: 'toggleDialogue',
      label: t('residentAssist.hotkeyToggleLabel'),
      desc: '随时启停已勾选的常驻辅助项',
      value: toggleDialogueKey,
    },
  ];

  return (
    <section id="section-hotkeys" className="space-y-6 scroll-mt-4">
      <DesktopOnlyWrapper>
        <div className="space-y-6">
          {/* Top standalone block: 全局快捷键 (05d) */}
          <div className="space-y-1">
            <h2 className="text-[15px] font-semibold text-text-primary pb-1">
              {t('settings.hotkeysGlobal')}
            </h2>
            <div className="mp-s-row">
              <div className="min-w-0">
                <div className="mp-s-label">{t('settings.hotkeysGlobal')}</div>
                <p className="mp-s-desc">{t('settings.hotkeysGlobalHint')}</p>
              </div>
              <div className="mp-s-ctrl">
                <SwitchButton
                  value={hotkeys.globalEnabled ?? false}
                  onChange={(v) => setHotkeys({ ...hotkeys, globalEnabled: v })}
                />
              </div>
            </div>
          </div>

          {/* Key mapping hairline rows */}
          <div className="space-y-1">
            <h2 className="text-[15px] font-semibold text-text-primary pb-1">按键映射</h2>
            <div>
              {rows.map(({ field, label, desc, value }) => {
                const defaultVal = DEFAULT_HOTKEYS[field];
                const isRecording = recordingField === field;
                const isCustomized = value !== defaultVal;
                return (
                  <div key={field} className="mp-s-row">
                    <div className="min-w-0">
                      <div className="mp-s-label">{label}</div>
                      <p className="mp-s-desc">{desc}</p>
                    </div>
                    <div className="mp-s-ctrl">
                      {isRecording && (
                        <span className="text-xs text-text-muted">按 Esc 取消</span>
                      )}
                      <KeycapButton
                        recordId={field}
                        value={formatHotkeyDisplay(value)}
                        recording={isRecording}
                        recordingLabel={t('redesign.hotkey.recording')}
                        isCustomized={isCustomized}
                        resetTitle={`${t('redesign.hotkey.resetDefault')} (${defaultVal})`}
                        ariaLabel={label}
                        onStartRecord={() => setRecordingField(isRecording ? null : field)}
                        onReset={() =>
                          setHotkeys({
                            ...hotkeys,
                            [field]: defaultVal,
                          })
                        }
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {hasConflict && (
            <div className="flex items-center gap-2 rounded-[8px] border border-warning/35 bg-warning/10 px-3 py-2 text-xs text-warning">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              <span>
                {t('settings.hotkeysConflict')}
                {hotkeys.globalEnabled && ` (${t('settings.hotkeysGlobalOnlyStart')})`}
              </span>
            </div>
          )}

          {globalHotkeyError && (
            <div className="flex items-start gap-2 rounded-[8px] border border-error/35 bg-error/10 px-3 py-2 text-xs text-error">
              <AlertCircle className="w-3.5 h-3.5 flex-shrink-0 mt-0.5" />
              <span>
                {globalHotkeyError.conflict
                  ? t('settings.hotkeysGlobalConflict', { combo: globalHotkeyError.combo })
                  : t('settings.hotkeysGlobalRegisterFailed', {
                      combo: globalHotkeyError.combo,
                      error: globalHotkeyError.message,
                    })}
              </span>
            </div>
          )}

          {/* Bottom soft hint box (05d) */}
          <div className="rounded-[10px] border border-border bg-bg-panel px-4 py-3 text-xs leading-5 text-text-secondary">
            {t('settings.hotkeysHint')}
            {t('residentAssist.hotkeyHintExtra')}
          </div>
        </div>
      </DesktopOnlyWrapper>
    </section>
  );
}
