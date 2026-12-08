import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Keyboard, Play, StopCircle, AlertCircle, Globe, Sparkles } from 'lucide-react';
import { useAppStore } from '@/stores/appStore';
import { SwitchButton, buildHotkeyCombo } from '@/components/FormControls';
import { DesktopOnlyWrapper } from '@/components/ui/DesktopOnlyWrapper';
import { KeycapButton } from '@/components/ui/KeycapButton';

type HotkeyField = 'startTasks' | 'stopTasks' | 'toggleDialogue';

const DEFAULT_HOTKEYS: Record<HotkeyField, string> = {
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
  const { hotkeys, setHotkeys } = useAppStore();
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
        // Left click on the active keycap itself is handled by onClick to cleanly toggle off.
        return;
      }
      // Clicking outside cancels recording and lets the external interaction proceed.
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
    icon: typeof Play;
    label: string;
    value: string;
  }> = [
    {
      field: 'startTasks',
      icon: Play,
      label: t('settings.hotkeysStartTasks'),
      value: hotkeys.startTasks || DEFAULT_HOTKEYS.startTasks,
    },
    {
      field: 'stopTasks',
      icon: StopCircle,
      label: t('settings.hotkeysStopTasks'),
      value: hotkeys.stopTasks || DEFAULT_HOTKEYS.stopTasks,
    },
    {
      field: 'toggleDialogue',
      icon: Sparkles,
      label: t('residentAssist.hotkeyToggleLabel'),
      value: toggleDialogueKey,
    },
  ];

  return (
    <section id="section-hotkeys" className="space-y-4 scroll-mt-4">
      <h2 className="text-sm font-semibold text-text-primary uppercase tracking-wider flex items-center gap-2">
        <Keyboard className="w-4 h-4" />
        {t('settings.hotkeys')}
      </h2>

      <DesktopOnlyWrapper>
        <div className="bg-bg-secondary rounded-xl p-4 border border-border space-y-4">
          <p className="text-xs leading-relaxed text-text-muted pr-24">
            {t('settings.hotkeysHint')}{t('residentAssist.hotkeyHintExtra')}
          </p>

          {/* 键帽映射行 */}
          <div className="divide-y divide-border/70 border-t border-border/70 pt-1">
            {rows.map(({ field, icon: Icon, label, value }) => {
              const defaultVal = DEFAULT_HOTKEYS[field];
              const isRecording = recordingField === field;
              const isCustomized = value !== defaultVal;
              return (
                <div
                  key={field}
                  className="flex flex-wrap items-center justify-between gap-3 py-2.5 last:pb-0"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Icon className="w-4 h-4 text-text-secondary shrink-0" />
                    <span className="text-sm font-medium text-text-primary">{label}</span>
                  </div>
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
              );
            })}
          </div>

          {hasConflict && (
            <div className="flex items-center gap-2 text-xs text-warning">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              <span>
                {t('settings.hotkeysConflict')}
                {hotkeys.globalEnabled && ` (${t('settings.hotkeysGlobalOnlyStart')})`}
              </span>
            </div>
          )}

          {/* 全局快捷键注册失败提示 */}
          {globalHotkeyError && (
            <div className="flex items-start gap-2 px-2.5 py-1.5 rounded-lg bg-error/10 text-error text-xs">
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

          {/* 全局快捷键开关 */}
          <div className="flex items-center justify-between gap-3 pt-3.5 border-t border-border">
            <div className="flex items-center gap-3 min-w-0">
              <Globe className="w-4 h-4 text-accent shrink-0" />
              <div className="min-w-0">
                <span className="text-sm font-medium text-text-primary">
                  {t('settings.hotkeysGlobal')}
                </span>
                <p className="text-xs text-text-muted mt-0.5">{t('settings.hotkeysGlobalHint')}</p>
              </div>
            </div>
            <SwitchButton
              value={hotkeys.globalEnabled ?? false}
              onChange={(v) => setHotkeys({ ...hotkeys, globalEnabled: v })}
            />
          </div>
        </div>
      </DesktopOnlyWrapper>
    </section>
  );
}
