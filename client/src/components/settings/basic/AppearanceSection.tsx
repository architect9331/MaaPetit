import { useSettingMatch } from '@/components/settings/settingFilter';
import clsx from 'clsx';
import { WallpaperPad } from './WallpaperPad';
import { Check } from 'lucide-react';
import { useWinterSnowSeason } from '@/utils/winterSnow';
import { useMemo, useCallback, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import {
  DndContext,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import { SortableContext, rectSortingStrategy } from '@dnd-kit/sortable';

import { useAppStore } from '@/stores/appStore';
import { useShallow } from 'zustand/react/shallow';
import { getAccentInfoList, type AccentColor, type CustomAccent } from '@/themes';
import { UiScaleControl } from './UiScaleControl';
import { SortableAccentTile } from './SortableAccentTile';
import { Segmented } from '../../ui/Segmented';
import { isTauri } from '@/utils/windowUtils';
import { getApiBase } from '@/utils/backendApi';
import { SwitchButton } from '@/components/FormControls';
import { HelpTip } from '@/components/ui/HelpTip';

interface AppearanceSectionProps {
  onOpenCreateAccentModal: () => void;
  onOpenEditAccentModal: (accent: CustomAccent) => void;
  onDeleteAccent: (id: string) => void;
}

export function AppearanceSection({
  onOpenCreateAccentModal,
  onOpenEditAccentModal,
  onDeleteAccent,
}: AppearanceSectionProps) {
  const show = useSettingMatch();
  const { t } = useTranslation();
  const {
    theme,
    setTheme,
    accentColor,
    setAccentColor,
    customAccents,
    reorderCustomAccents,
    language,
    backgroundImage,
    setBackgroundImage,
    winterSnowEnabled,
    setWinterSnowEnabled,
    interfaceMotionEnabled,
    setInterfaceMotionEnabled,
  } = useAppStore(
    useShallow((state) => ({
      theme: state.theme,
      setTheme: state.setTheme,
      accentColor: state.accentColor,
      setAccentColor: state.setAccentColor,
      customAccents: state.customAccents,
      reorderCustomAccents: state.reorderCustomAccents,
      language: state.language,
      backgroundImage: state.backgroundImage,
      setBackgroundImage: state.setBackgroundImage,
      winterSnowEnabled: state.winterSnowEnabled,
      setWinterSnowEnabled: state.setWinterSnowEnabled,
      interfaceMotionEnabled: state.interfaceMotionEnabled,
      setInterfaceMotionEnabled: state.setInterfaceMotionEnabled,
    })),
  );

  // 获取强调色列表（包含自定义强调色）
  const inSeason = useWinterSnowSeason();
  const accentColors = useMemo(
    () => getAccentInfoList(language, customAccents),
    [language, customAccents],
  );

  const customAccentIds = useMemo(() => customAccents.map((a) => a.id), [customAccents]);

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));

  const handleAccentDragEnd = useCallback(
    (event: DragEndEvent) => {
      const { active, over } = event;
      if (!over || active.id === over.id) return;
      const oldIndex = customAccentIds.indexOf(String(active.id));
      const newIndex = customAccentIds.indexOf(String(over.id));
      if (oldIndex === -1 || newIndex === -1) return;
      reorderCustomAccents(oldIndex, newIndex);
    },
    [customAccentIds, reorderCustomAccents],
  );

  const importSequence = useRef(0);
  const chooseBackground = async () => {
    if (!isTauri()) {
      const picker = document.createElement('input');
      picker.type = 'file';
      picker.accept = 'image/png,image/jpeg,image/webp';
      picker.onchange = async () => {
        const file = picker.files?.[0];
        if (!file) return;
        const sequence = ++importSequence.current;
        try {
          const response = await fetch(`${getApiBase()}/background-image`, {
            method: 'POST',
            body: file,
          });
          if (!response.ok) throw new Error(String(response.status));
          const name = await response.json();
          if (sequence === importSequence.current) setBackgroundImage(name);
        } catch (error) {
          if (sequence !== importSequence.current) return;
          window.alert(t('settings.backgroundImage') + ' · ' + String(error));
        }
      };
      picker.click();
      return;
    }
    try {
      const { open } = await import('@tauri-apps/plugin-dialog');
      const file = await open({
        multiple: false,
        filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
      });
      const path = Array.isArray(file) ? file[0] : file;
      if (path) {
        const sequence = ++importSequence.current;
        const { invoke } = await import('@tauri-apps/api/core');
        const name = await invoke<string>('import_background', { path });
        if (sequence === importSequence.current) setBackgroundImage(name);
      }
    } catch (err) {
      console.error('Failed to select background image:', err);
    }
  };

  return (
    <section id="section-appearance" className="space-y-4">
      <h2
        className={clsx(
          'text-title font-bold text-text-primary',
          isTauri() && '[@media(max-height:360px)]:sr-only',
        )}
      >
        {t('settings.nav.appearance')}
      </h2>

      <div hidden={!show('settings.theme', 'settings.accentColor')} className="mp-card space-y-4 p-4">
        <div hidden={!show('settings.theme')} className="flex flex-wrap items-center justify-between gap-2">
          <div className="mp-set-row-label">{t('settings.theme')}</div>
          <Segmented
            semantic="toggle"
            ariaLabel={t('settings.theme')}
            value={theme}
            onChange={setTheme}
            options={(['light', 'dark', 'system'] as const).map((value) => ({
              value,
              label: t(`settings.theme${value.charAt(0).toUpperCase() + value.slice(1)}`),
            }))}
          />
        </div>
        <div hidden={!show('settings.accentColor')} role="group" aria-labelledby="appearance-accent">
          <div className="mp-set-row-label mb-3" id="appearance-accent">{t('settings.accentColor')}</div>
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragEnd={handleAccentDragEnd}
          >
            <SortableContext items={customAccentIds} strategy={rectSortingStrategy}>
              <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,122px),1fr))] sm:grid-cols-3 gap-2">
                {accentColors.map((accent) => {
                  const isSelected = accentColor === accent.name;
                  if (accent.isCustom) {
                    const customAccent = customAccents.find((a) => a.name === accent.name);
                    if (!customAccent) return null;
                    return (
                      <SortableAccentTile
                        key={customAccent.id}
                        accent={accent}
                        customAccent={customAccent}
                        isSelected={isSelected}
                        onSelect={() => setAccentColor(accent.name as AccentColor)}
                        onEdit={() => onOpenEditAccentModal(customAccent)}
                        onDelete={() => onDeleteAccent(customAccent.id)}
                      />
                    );
                  }

                  return (
                    <button
                      key={accent.name}
                      type="button"
                      onClick={() => setAccentColor(accent.name as AccentColor)}
                      className="mp-choice"
                      aria-pressed={isSelected}
                    >
                      <span
                        className="w-6 h-6 rounded-full flex-shrink-0 border border-border"
                        style={{
                          background: `linear-gradient(135deg, ${accent.color} 50%, ${accent.secondary ?? accent.color} 50%)`,
                        }}
                      />
                      <span className="truncate">{accent.label}</span>
                      {isSelected && <Check size={16} aria-hidden className="ml-auto text-accent shrink-0" />}
                    </button>
                  );
                })}

                {/* + 新增自定义强调色 */}
                <button
                  type="button"
                  onClick={onOpenCreateAccentModal}
                  className="min-h-10 flex items-center justify-center px-3 rounded-md text-reading font-medium bg-bg-canvas border border-dashed border-border-strong hover:border-accent hover:text-accent text-text-muted transition-colors"
                  data-mp-tooltip={t('settings.addCustomAccent')}
                >
                  <span>+ {t('common.add', '添加')}</span>
                </button>
              </div>
            </SortableContext>
          </DndContext>
        </div>
      </div>

      {isTauri() && show('settings.uiScale') && <UiScaleControl />}
      {show('settings.backgroundImage') && <WallpaperPad
        key={backgroundImage}
        accents={accentColors}
        hasImage={!!backgroundImage}
        onChoose={chooseBackground}
        onRemove={() => {
          importSequence.current++;
          setBackgroundImage(undefined);
        }}
      />}
      <div hidden={(!inSeason || !show('settings.winterSnow')) && !show('settings.interfaceMotionEnabled')} className="mp-card">
        <div hidden={!inSeason || !show('settings.winterSnow')} className="mp-set-row">
          <div className="mp-set-row-left">
            <div className="mp-set-row-label">{t('settings.winterSnow')}</div>
            <div className="text-xs text-text-muted">{t('settings.winterSnowHint')}</div>
          </div>
          <SwitchButton value={winterSnowEnabled} onChange={setWinterSnowEnabled} ariaLabel={t('settings.winterSnow')} />
        </div>
        <div hidden={!show('settings.interfaceMotionEnabled')} className="mp-set-row">
          <div className="mp-set-row-left">
            <div className="mp-set-row-label">
              <span>{t('settings.interfaceMotionEnabled')}</span>
              <HelpTip alwaysVisible content={t('settings.interfaceMotionEnabledHint')} />
            </div>
          </div>
          <div className="mp-set-row-right">
            <SwitchButton
              value={interfaceMotionEnabled}
              onChange={setInterfaceMotionEnabled}
              ariaLabel={t('settings.interfaceMotionEnabled')}
            />
          </div>
        </div>
      </div>
    </section>
  );
}
