import { useSettingMatch } from '@/components/settings/settingFilter';
import clsx from 'clsx';
import { WallpaperPad } from './WallpaperPad';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useWinterSnowSeason } from '@/utils/winterSnow';
import { useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useAppStore } from '@/stores/appStore';
import { useShallow } from 'zustand/react/shallow';
import { getAccentInfoList, type AccentColor, type CustomAccent } from '@/themes';
import { UiScaleControl } from './UiScaleControl';
import { SelectDropdown, type SelectDropdownOption } from '../../ui/SelectDropdown';
import { Segmented } from '../../ui/Segmented';
import { isTauri } from '@/utils/windowUtils';
import { getApiBase } from '@/utils/backendApi';
import { SwitchButton } from '@/components/FormControls';
import { HelpTip } from '@/components/ui/HelpTip';

/** Sentinel option value for the "add accent" row in the accent dropdown. */
const ADD_ACCENT_VALUE = '__add-accent__';

/**
 * The default 180px menu is too narrow for a selected custom accent: the selected
 * check, edit and delete controls all share the row with a hex-code name such as
 * `#5D4E6D`, which then wraps onto a second line. Give the accent list enough
 * width to keep the name on one line while still leaving long custom names room
 * to wrap gracefully.
 */
const ACCENT_MENU_MIN_WIDTH = 210;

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

  /**
   * The accent list as dropdown options: a colour swatch on the left, the name on the
   * right. The swatch shows both halves of a two-tone accent so a gradient accent is
   * recognisable before it is applied.
   *
   * The swatch uses `box-shadow` for its edge rather than `border`: a border sits inside
   * the element and the gradient is painted up to it, which leaves a ring of the element's
   * own background showing between the colour and the edge.
   */
  const accentOptions = useMemo<SelectDropdownOption[]>(() => {
    const list: SelectDropdownOption[] = accentColors.map((accent) => {
      const custom = customAccents.find((item) => item.name === accent.name);
      return {
        value: accent.name,
        label: accent.label,
        leading: (
          <span
            aria-hidden="true"
            className="block size-4 shrink-0 rounded-full"
            style={{
              background: `linear-gradient(135deg, ${accent.color} 50%, ${accent.secondary ?? accent.color} 50%)`,
              boxShadow: 'inset 0 0 0 1px rgba(0, 0, 0, 0.12)',
            }}
          />
        ),
        // A custom accent carries its own edit and delete affordances; a built-in one
        // cannot be changed, so it has none.
        trailing: custom ? (
          <span className="flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              aria-label={t('settings.editCustomAccent', '编辑')}
              title={t('settings.editCustomAccent', '编辑')}
              className="grid size-6 place-items-center rounded-sm text-text-muted hover:bg-bg-hover hover:text-text-primary"
              onClick={(event) => {
                event.stopPropagation();
                onOpenEditAccentModal(custom);
              }}
            >
              <Pencil className="size-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label={t('settings.deleteCustomAccent', '删除')}
              title={t('settings.deleteCustomAccent', '删除')}
              className="grid size-6 place-items-center rounded-sm text-text-muted hover:bg-bg-hover hover:text-error"
              onClick={(event) => {
                event.stopPropagation();
                onDeleteAccent(custom.id);
              }}
            >
              <Trash2 className="size-3.5" aria-hidden="true" />
            </button>
          </span>
        ) : null,
      };
    });

    // Adding an accent is a choice in the same list, not a control beside it.
    list.push({
      value: ADD_ACCENT_VALUE,
      label: t('settings.addCustomAccent'),
      leading: (
        <span
          aria-hidden="true"
          className="grid size-4 shrink-0 place-items-center rounded-full border border-dashed border-border-strong text-text-muted"
        >
          <Plus className="size-2.5" />
        </span>
      ),
    });
    return list;
  }, [accentColors, customAccents, onOpenEditAccentModal, onDeleteAccent, t]);

  /** Choosing the add entry opens the create dialog instead of selecting a colour. */
  const chooseAccent = (value: string) => {
    if (value === ADD_ACCENT_VALUE) {
      onOpenCreateAccentModal();
      return;
    }
    setAccentColor(value as AccentColor);
  };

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

      {/*
        Theme and accent colour sit together because they are both appearance choices. The
        card carries no padding of its own — `mp-set-row` already supplies its own inline
        padding, and adding more here would inset these rows relative to the rest of the
        settings page.
      */}
      <div hidden={!show('settings.theme', 'settings.accentColor')} className="mp-card">
        <div hidden={!show('settings.theme')} className="mp-set-row">
          <div className="mp-set-row-left">
            <div className="mp-set-row-label">{t('settings.theme')}</div>
          </div>
          <div className="mp-set-row-right">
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
        </div>
        <div hidden={!show('settings.accentColor')} className="mp-set-row">
          <div className="mp-set-row-left">
            <div className="mp-set-row-label">{t('settings.accentColor')}</div>
          </div>
          <div className="mp-set-row-right">
            <SelectDropdown
              ariaLabel={t('settings.accentColor')}
              className="w-40 max-w-full"
              value={accentColor}
              options={accentOptions}
              onChange={chooseAccent}
              minMenuWidth={ACCENT_MENU_MIN_WIDTH}
            />
          </div>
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
