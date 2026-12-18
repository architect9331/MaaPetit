import { uiLanguage } from '@/i18n';
import examples from './reportExamples.json';

export function reportPreview(
  language: string | undefined,
  detailLevel: 'compact' | 'detailed',
  includeFishingStats: boolean,
  event: 'progress' | 'failure' = 'failure',
) {
  // Sample copy exists only for simplified Chinese and English.
  const resolved = uiLanguage(language);
  const locale = resolved === 'zh-CN' || resolved === 'zh-TW' ? 'zh-CN' : 'en-US';
  const key = `${event}/${locale}/${detailLevel}/${includeFishingStats ? 'with' : 'without'}` as const;
  return examples[key];
}

/** Catch-notification sample language. Every supported UI language has its own copy. */
export function catchPreviewLanguage(language: string) {
  return uiLanguage(language);
}

export function reportMarkdownPreview({ title, content }: { title: string; content: string }) {
  const escape = (text: string) => text.replace(/[\\*_{}\[\]()#+!|<>]/g, character => '\\' + character);
  return `**${escape(title)}**\n\n${escape(content)}`;
}
