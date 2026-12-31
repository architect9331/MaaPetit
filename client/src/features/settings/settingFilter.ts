import { createContext, useContext } from 'react';

// An empty key list matches only an unfiltered section (supplemental content).
export type SettingMatch = (...keys: string[]) => boolean;

// No filter outside SettingsPage, including standalone versions of embedded cards.
export const showAllSettings: SettingMatch = () => true;
export const SettingFilter = createContext<SettingMatch>(showAllSettings);
export function useSettingMatch() {
  return useContext(SettingFilter);
}
