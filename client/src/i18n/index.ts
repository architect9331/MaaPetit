import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';

/**
 * 支持的语言配置
 * - key: MXU 使用的语言代码（BCP 47 格式）
 * - interfaceKey: interface.json 翻译文件中使用的语言键（ProjectInterface V2 协议规范）
 */
export const SUPPORTED_LANGUAGES = {
  'zh-CN': { interfaceKey: 'zh_cn' },
  'zh-TW': { interfaceKey: 'zh_tw' },
  'en-US': { interfaceKey: 'en_us' },
  'ja-JP': { interfaceKey: 'ja_jp' },
  'ko-KR': { interfaceKey: 'ko_kr' },
} as const;

export type SupportedLanguage = keyof typeof SUPPORTED_LANGUAGES;
export type LanguagePreference = SupportedLanguage | 'system';

/** 获取所有支持的语言列表 */
export const getSupportedLanguages = (): SupportedLanguage[] => {
  return Object.keys(SUPPORTED_LANGUAGES) as SupportedLanguage[];
};

/** 尝试从浏览器/系统语言推断一个支持的语言 */
export const detectSystemLanguage = (): SupportedLanguage => {
  const candidates: string[] = [];

  if (typeof navigator !== 'undefined') {
    if (Array.isArray(navigator.languages)) candidates.push(...navigator.languages);
    if (navigator.language) candidates.push(navigator.language);
  }

  // 精确匹配
  for (const c of candidates) {
    if (c in SUPPORTED_LANGUAGES) return c as SupportedLanguage;
  }

  // 前缀匹配（如 zh -> zh-CN）
  for (const c of candidates) {
    const prefix = c.split('-')[0];
    const matched = getSupportedLanguages().find((lang) => lang.startsWith(prefix));
    if (matched) return matched;
  }

  return 'en-US';
};

/** 将语言偏好解析为实际使用的语言（i18n/label 等需要具体语言） */
export const resolveLanguagePreference = (pref: LanguagePreference): SupportedLanguage => {
  return pref === 'system' ? detectSystemLanguage() : pref;
};

/** 获取 interface.json 翻译键（用于 ProjectInterface 国际化） */
export const getInterfaceLangKey = (lang: LanguagePreference | string): string => {
  const resolved = resolveLanguagePreference(
    (lang === 'system' ? 'system' : (lang as SupportedLanguage)) as LanguagePreference,
  );
  const config = SUPPORTED_LANGUAGES[resolved];
  // 默认回退到英文
  return config?.interfaceKey ?? SUPPORTED_LANGUAGES['en-US'].interfaceKey;
};

/** 从 localStorage 读取语言偏好（可能为 system） */
export const getStoredLanguagePreference = (): LanguagePreference | null => {
  try {
    const stored = localStorage.getItem('mxu-language');
    if (!stored) return null;
    if (stored === 'system') return 'system';
    if (stored in SUPPORTED_LANGUAGES) return stored as SupportedLanguage;
  } catch {
    // ignore storage errors
  }
  return null;
};

const localeLoaders: Record<SupportedLanguage, () => Promise<{ default: Record<string, unknown> }>> = {
  'zh-CN': () => import('./locales/zh-CN'),
  'zh-TW': () => import('./locales/zh-TW'),
  'en-US': () => import('./locales/en-US'),
  'ja-JP': () => import('./locales/ja-JP'),
  'ko-KR': () => import('./locales/ko-KR'),
};

const loadedLocales = new Set<SupportedLanguage>();
const localePromises = new Map<SupportedLanguage, Promise<void>>();

/** 动态加载单个语言包并注册到 i18next，重复调用自动去重 */
export async function loadLocale(lang: SupportedLanguage): Promise<void> {
  if (loadedLocales.has(lang)) return;

  const existing = localePromises.get(lang);
  if (existing) return existing;

  const loader = localeLoaders[lang] ?? localeLoaders['en-US'];
  const promise = loader()
    .then((mod) => {
      i18n.addResourceBundle(lang, 'translation', mod.default, true, true);
      loadedLocales.add(lang);
    })
    .finally(() => {
      localePromises.delete(lang);
    });

  localePromises.set(lang, promise);
  return promise;
}

// 获取系统语言或存储的语言偏好
const getInitialLanguage = (): SupportedLanguage => {
  const storedPref = getStoredLanguagePreference();
  if (storedPref) return resolveLanguagePreference(storedPref);
  return detectSystemLanguage();
};

const initialLanguage = getInitialLanguage();

void i18n.use(initReactI18next).init({
  resources: {},
  lng: initialLanguage,
  fallbackLng: 'en-US',
  interpolation: {
    escapeValue: false,
  },
  react: {
    useSuspense: false,
    bindI18n: 'languageChanged loaded',
    bindI18nStore: 'added removed',
  },
});

/** 首个激活语言包的加载 Promise，供入口在首屏渲染前等待（仅加载当前一种语言） */
export const i18nReady: Promise<void> = loadLocale(initialLanguage);

let languageSwitchSeq = 0;

export const setLanguage = async (pref: LanguagePreference): Promise<void> => {
  const seq = ++languageSwitchSeq;
  try {
    localStorage.setItem('mxu-language', pref);
  } catch {
    // ignore storage errors
  }
  const resolved = resolveLanguagePreference(pref);
  await loadLocale(resolved);
  if (seq !== languageSwitchSeq) return;
  await i18n.changeLanguage(resolved);
};

export default i18n;
