import { Monitor, Moon, Sun } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import type { AppSettings } from '@/types/config';

type Theme = AppSettings['theme'];

/**
 * Theme mode picker: one preview orb per mode, built the way t3 code builds its theme
 * circles rather than as a row of text labels.
 *
 * Each orb shows what that mode actually looks like with the current accent, so the choice
 * is made by looking. All three modes are explicit buttons — light, dark and system — so
 * following the system is a visible option instead of a hidden second press on whichever
 * mode happens to be active.
 *
 * The system orb previews what the operating system currently reports, not the theme in
 * effect: picking "dark" while the OS is light must still show the system orb as light,
 * because that is what "follow the system" would give you.
 */
export function ThemeModePicker({
  value,
  systemAppearance,
  onChange,
}: {
  value: Theme;
  /** What the OS reports right now, independent of the selected theme. */
  systemAppearance: 'light' | 'dark';
  onChange: (mode: Theme) => void;
}) {
  const { t } = useTranslation();
  const modes = [
    { mode: 'light' as const, label: t('settings.themeLight', '浅色'), Icon: Sun },
    { mode: 'dark' as const, label: t('settings.themeDark', '深色'), Icon: Moon },
    { mode: 'system' as const, label: t('settings.themeSystem', '系统'), Icon: Monitor },
  ];

  return (
    <div
      role="radiogroup"
      aria-label={t('settings.theme', '主题')}
      className="mp-theme-modes"
      /* The badges are coloured by the picked mode, not by each orb's own brightness, so
         the row reads as one control. Under "system" the OS appearance decides. */
      data-mode={value === 'system' ? systemAppearance : value}
    >
      {modes.map(({ mode, label, Icon }) => {
        const selected = value === mode;
        // Under "system" the concrete appearances are both in play, so both are marked.
        const live = mode === 'system' ? selected : selected || value === 'system';
        // The system orb shows whatever the OS reports.
        const preview = mode === 'system' ? systemAppearance : mode;
        return (
          <button
            key={mode}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={label}
            title={label}
            onClick={() => onChange(mode)}
            className="mp-theme-mode"
            data-mode={mode}
            data-preview={preview}
            data-active={live ? 'true' : 'false'}
            data-selected={selected ? 'true' : 'false'}
          >
            <span aria-hidden="true" className="mp-theme-mode-orb" />
            {/* The badge identifies which mode this orb stands for, so it is always
                present. Its colours follow the orb it sits on, see the CSS. */}
            <span aria-hidden="true" className="mp-theme-mode-badge">
              <Icon className="size-3" strokeWidth={2.5} />
            </span>
          </button>
        );
      })}
    </div>
  );
}
