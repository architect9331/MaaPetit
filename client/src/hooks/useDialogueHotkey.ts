import { useTranslation } from 'react-i18next';
import { useAppStore } from '@/stores/appStore';

const MOUSE_KEYS: Readonly<Record<string, string>> = {
  MouseX1: 'mouseKey.x1', MouseX2: 'mouseKey.x2', MouseMiddle: 'mouseKey.middle',
};

/** The key that turns the resident assist on and off, as the player reads it */
export function useDialogueHotkey(): string {
  const { t } = useTranslation();
  const key = useAppStore((s) => s.hotkeys?.toggleDialogue || 'F9');
  return MOUSE_KEYS[key] ? t(MOUSE_KEYS[key]) : key;
}
