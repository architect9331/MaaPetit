import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import zhCN from './locales/zh-CN';
import zhTW from './locales/zh-TW';
import enUS from './locales/en-US';
import jaJP from './locales/ja-JP';
import koKR from './locales/ko-KR';
import viVN from './locales/vi-VN';

/**
 * 语言资源注册表
 * - key: MXU 使用的语言代码（BCP 47 格式）
 * - interfaceKey: interface.json 翻译文件中使用的语言键
 * - translation: 客户端 UI 语言包
 */
export const SUPPORTED_LANGUAGES = {
  'zh-CN': { interfaceKey: 'zh_cn', translation: zhCN },
  'zh-TW': { interfaceKey: 'zh_tw', translation: zhTW },
  'en-US': { interfaceKey: 'en_us', translation: enUS },
  'ja-JP': { interfaceKey: 'ja_jp', translation: jaJP },
  'ko-KR': { interfaceKey: 'ko_kr', translation: koKR },
  'vi-VN': { interfaceKey: 'vi_vn', translation: viVN },
} as const;

export type SupportedLanguage = keyof typeof SUPPORTED_LANGUAGES;
export type LanguagePreference = SupportedLanguage | 'system';

/** 获取所有支持的语言列表 */
export const getSupportedLanguages = (): SupportedLanguage[] => {
  return Object.keys(SUPPORTED_LANGUAGES) as SupportedLanguage[];
};

function matchLanguageTag(language: string | null | undefined): SupportedLanguage | undefined {
  if (!language || language === 'system') return undefined;
  const normalized = language.trim();
  if (normalized in SUPPORTED_LANGUAGES) return normalized as SupportedLanguage;
  const prefix = normalized.split('-')[0].toLowerCase();
  return getSupportedLanguages().find((lang) => lang.toLowerCase().startsWith(`${prefix}-`));
}

/** 尝试从浏览器/系统语言推断一个支持的语言 */
export const detectSystemLanguage = (): SupportedLanguage => {
  const candidates: string[] = [];

  if (typeof navigator !== 'undefined') {
    if (Array.isArray(navigator.languages)) candidates.push(...navigator.languages);
    if (navigator.language) candidates.push(navigator.language);
  }

  // Prefer an exact supported tag from the complete candidate list. This
  // prevents an earlier broad `zh-*` candidate from hiding a later `zh-TW`.
  for (const candidate of candidates) {
    const normalized = candidate.trim().toLowerCase();
    const matched = getSupportedLanguages().find((language) => language.toLowerCase() === normalized);
    if (matched) return matched;
  }

  for (const candidate of candidates) {
    const matched = matchLanguageTag(candidate);
    if (matched) return matched;
  }

  return 'en-US';
};

/** 统一解析语言标签、system 偏好和未知输入。 */
export function uiLanguage(language: string | null | undefined = i18n.language): SupportedLanguage {
  if (!language || language === 'system') return detectSystemLanguage();
  return matchLanguageTag(language) ?? 'en-US';
}

/** 将语言偏好解析为实际使用的语言（i18n/label 等需要具体语言） */
export const resolveLanguagePreference = (pref: LanguagePreference | string | null | undefined): SupportedLanguage => {
  return uiLanguage(pref);
};

/** 获取 interface.json 翻译键（用于 ProjectInterface 国际化） */
export const getInterfaceLangKey = (lang: LanguagePreference | string | null | undefined): string => {
  return SUPPORTED_LANGUAGES[uiLanguage(lang)].interfaceKey;
};

/** localStorage is absent in the Node test runtime. */
function browserStorage(): Storage | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    return null;
  }
}

/** 从 localStorage 读取语言偏好（可能为 system） */
export const getStoredLanguagePreference = (): LanguagePreference | null => {
  let stored: string | null = null;
  try {
    stored = browserStorage()?.getItem('mxu-language') ?? null;
  } catch {
    return null;
  }
  if (!stored) return null;
  if (stored === 'system') return 'system';
  if (stored in SUPPORTED_LANGUAGES) return stored as SupportedLanguage;
  return null;
};

// 从同一注册表派生 i18next 资源，避免语言清单重复维护。
export const resources = Object.fromEntries(
  getSupportedLanguages().map((language) => [language, { translation: SUPPORTED_LANGUAGES[language].translation }]),
) as Record<SupportedLanguage, { translation: (typeof SUPPORTED_LANGUAGES)[SupportedLanguage]['translation'] }>;

// 获取系统语言或存储的语言偏好
const getInitialLanguage = (): SupportedLanguage => {
  return uiLanguage(getStoredLanguagePreference());
};

// Also covers language changes sent directly to the overlay windows.
i18n.on('languageChanged', (language) => {
  if (typeof document !== 'undefined' && document.documentElement) document.documentElement.lang = language;
});

// Bundled resources: init synchronously so t() is ready on the first import,
// including the Node test runtime (initImmediate defaults to a later tick).
i18n.use(initReactI18next).init({
  resources,
  lng: getInitialLanguage(),
  fallbackLng: 'en-US',
  initImmediate: false,
  interpolation: {
    escapeValue: false,
  },
});

export const setLanguage = (pref: LanguagePreference) => {
  const resolved = uiLanguage(pref);
  void i18n.changeLanguage(resolved);
  try {
    browserStorage()?.setItem('mxu-language', pref);
  } catch {
    // Restricted storage must not break the in-memory switch.
  }
};

export default i18n;
