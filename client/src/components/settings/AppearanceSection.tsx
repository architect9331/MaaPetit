import { useMemo, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Palette } from 'lucide-react';
import clsx from 'clsx';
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
import { SortableAccentTile } from './SortableAccentTile';
import { SelectDropdown } from '@/components/ui/SelectDropdown';
import { isTauri } from '@/utils/windowUtils';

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
  const { t } = useTranslation();
  const {
    theme,
    setTheme,
    accentColor,
    setAccentColor,
    customAccents,
    reorderCustomAccents,
    language,
    setLanguage,
    backgroundImage,
    setBackgroundImage,
    backgroundOpacity,
    setBackgroundOpacity,
  } = useAppStore(
    useShallow((state) => ({
      theme: state.theme,
      setTheme: state.setTheme,
      accentColor: state.accentColor,
      setAccentColor: state.setAccentColor,
      customAccents: state.customAccents,
      reorderCustomAccents: state.reorderCustomAccents,
      language: state.language,
      setLanguage: state.setLanguage,
      backgroundImage: state.backgroundImage,
      setBackgroundImage: state.setBackgroundImage,
      backgroundOpacity: state.backgroundOpacity,
      setBackgroundOpacity: state.setBackgroundOpacity,
    })),
  );

  // 获取强调色列表（包含自定义强调色）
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

  const handleLanguageChange = (
    lang: 'system' | 'zh-CN' | 'zh-TW' | 'en-US' | 'ja-JP' | 'ko-KR',
  ) => {
    setLanguage(lang);
  };

  return (
    <section id="section-appearance" className="space-y-6 scroll-mt-4">
      <h2 className="text-[14px] font-semibold text-text-primary flex items-center gap-2">
        <Palette className="w-4 h-4 text-text-muted md:hidden" />
        {t('settings.appearance')}
      </h2>

      {/* 主题模式 (Artideck 05e 3-card visual preview) */}
      <div className="space-y-2.5">
        <div className="text-[13.5px] font-medium text-text-primary">{t('settings.theme')}</div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {(['system', 'light', 'dark'] as const).map((t_) => {
            const active = theme === t_;
            return (
              <button
                key={t_}
                type="button"
                onClick={() => setTheme(t_)}
                aria-pressed={active}
                className={clsx(
                  'group text-left rounded-[12px] border p-2.5 transition-all bg-bg-elevated',
                  active
                    ? 'border-accent ring-1 ring-accent/25'
                    : 'border-border hover:border-border-strong',
                )}
              >
                {/* Mini window preview matching Artideck 05e */}
                <div className="h-[58px] rounded-[7px] border border-border overflow-hidden flex mb-2.5">
                  {t_ === 'system' ? (
                    <>
                      <div className="w-1/2 bg-[#FFFFFF] flex flex-col justify-between p-1.5 border-r border-border">
                        <div className="h-1.5 w-8 rounded-full bg-[#CBD5E1]" />
                        <div className="h-2.5 w-6 rounded-[4px] bg-accent" />
                      </div>
                      <div className="w-1/2 bg-[#0F141D] flex flex-col justify-between p-1.5">
                        <div className="h-1.5 w-8 rounded-full bg-[#334155]" />
                        <div className="h-2.5 w-6 rounded-[4px] bg-accent self-end" />
                      </div>
                    </>
                  ) : t_ === 'light' ? (
                    <>
                      <div className="w-[30%] bg-[#F1F5F9] border-r border-[#E2E8F0] p-1.5 space-y-1">
                        <div className="h-1.5 w-full rounded-full bg-[#CBD5E1]" />
                        <div className="h-1.5 w-2/3 rounded-full bg-[#E2E8F0]" />
                      </div>
                      <div className="flex-1 bg-[#FFFFFF] p-1.5 flex flex-col justify-between">
                        <div className="h-1.5 w-1/2 rounded-full bg-[#E2E8F0]" />
                        <div className="h-2.5 w-8 rounded-[4px] bg-accent self-end" />
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="w-[30%] bg-[#161B26] border-r border-[#263042] p-1.5 space-y-1">
                        <div className="h-1.5 w-full rounded-full bg-[#334155]" />
                        <div className="h-1.5 w-2/3 rounded-full bg-[#1E293B]" />
                      </div>
                      <div className="flex-1 bg-[#0F141D] p-1.5 flex flex-col justify-between">
                        <div className="h-1.5 w-1/2 rounded-full bg-[#263042]" />
                        <div className="h-2.5 w-8 rounded-[4px] bg-accent self-end" />
                      </div>
                    </>
                  )}
                </div>
                <div className="flex items-center justify-between gap-2 px-0.5">
                  <span className="text-[13px] font-medium text-text-primary">
                    {t(`settings.theme${t_.charAt(0).toUpperCase() + t_.slice(1)}`)}
                  </span>
                  {active && <Check className="w-3.5 h-3.5 text-accent shrink-0" />}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* 界面语言 (Artideck 05c hairline select row) */}
      <div className="mp-s-row border-t border-border">
        <div className="min-w-0">
          <div className="text-[13.5px] font-medium text-text-primary">{t('settings.language')}</div>
          <div className="text-[12px] text-text-secondary mt-0.5">
            {t('settings.languageSystem')} / 简体中文 / 繁體中文 / English / 日本語 / 한국어
          </div>
        </div>
        <SelectDropdown
          ariaLabel={t('settings.language')}
          value={language}
          onChange={(val) =>
            handleLanguageChange(
              val as 'system' | 'zh-CN' | 'zh-TW' | 'en-US' | 'ja-JP' | 'ko-KR',
            )
          }
          className="w-[200px] shrink-0"
          triggerClassName="text-[13px]"
          minMenuWidth={200}
          options={[
            { value: 'system', label: t('settings.languageSystem') },
            { value: 'zh-CN', label: '简体中文' },
            { value: 'zh-TW', label: '繁體中文' },
            { value: 'en-US', label: 'English' },
            { value: 'ja-JP', label: '日本語' },
            { value: 'ko-KR', label: '한국어' },
          ]}
        />
      </div>

      {/* 强调色 */}
      <div className="py-3.5 border-b border-border space-y-3">
        <div className="text-[13.5px] font-medium text-text-primary">{t('settings.accentColor')}</div>
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={handleAccentDragEnd}
        >
          <SortableContext items={customAccentIds} strategy={rectSortingStrategy}>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2">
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
                    className={clsx(
                      'relative flex items-center gap-2 px-3 py-2 rounded-[8px] text-[13px] font-medium transition-colors bg-bg-elevated border',
                      isSelected
                        ? 'border-accent bg-[var(--mp-accent-soft)] text-accent'
                        : 'border-border text-text-secondary hover:border-border-strong hover:text-text-primary',
                    )}
                    aria-pressed={isSelected}
                  >
                    <span
                      className="w-4 h-4 rounded-full flex-shrink-0 border border-border"
                      style={{ background: `linear-gradient(135deg, ${accent.color} 50%, ${accent.secondary ?? accent.color} 50%)` }}
                    />
                    <span className="truncate">{accent.label}</span>
                  </button>
                );
              })}

              {/* + 新增自定义强调色 */}
              <button
                type="button"
                onClick={onOpenCreateAccentModal}
                className="flex items-center justify-center px-3 py-2 rounded-[8px] text-sm font-medium bg-bg-panel border border-dashed border-border-strong hover:border-accent hover:text-accent text-text-muted transition-colors"
                title={t('settings.addCustomAccent')}
              >
                <span className="text-sm">+</span>
              </button>
            </div>
          </SortableContext>
        </DndContext>
      </div>

      {/* 背景图片 */}
      <div className="space-y-3">
        <div className="mp-s-row !border-b-0 !py-1">
          <div className="min-w-0">
            <div className="text-[13.5px] font-medium text-text-primary">
              {t('settings.backgroundImage')}
            </div>
            {backgroundImage && (
              <div className="text-[12px] text-text-muted truncate mt-0.5">{backgroundImage}</div>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={async () => {
                if (!isTauri()) return;
                try {
                  const { open } = await import('@tauri-apps/plugin-dialog');
                  const file = await open({
                    multiple: false,
                    filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
                  });
                  if (Array.isArray(file)) {
                    if (file[0]) setBackgroundImage(file[0]);
                  } else if (file) {
                    setBackgroundImage(file);
                  }
                } catch (err) {
                  console.error('Failed to select background image:', err);
                }
              }}
              disabled={!isTauri()}
              className="mp-btn mp-btn-sm disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {t('settings.selectBackgroundImage')}
            </button>
            {backgroundImage && (
              <button
                type="button"
                onClick={() => setBackgroundImage(undefined)}
                className="mp-btn mp-btn-sm"
              >
                {t('settings.removeBackgroundImage')}
              </button>
            )}
          </div>
        </div>
        {backgroundImage && (
          <div className="mp-s-row border-t border-border">
            <span className="text-[13px] text-text-secondary">
              {t('settings.backgroundOpacity')} ({backgroundOpacity}%)
            </span>
            <input
              type="range"
              min="0"
              max="100"
              value={backgroundOpacity}
              onChange={(e) => setBackgroundOpacity(Number(e.target.value))}
              className="w-[200px] accent-accent"
            />
          </div>
        )}
      </div>
    </section>
  );
}
