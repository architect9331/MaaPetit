import i18n, { uiLanguage } from '@/i18n';
import { localizedItemName } from '@/utils/handbook';
import examples from './reportExamples.json';

type ReportSample = { title: string; content: string };

function sampleFish(language: string) {
  const separator = i18n.getFixedT(language)('residentAssist.itemSeparator');
  const named = (zhName: string, enName: string, count: number) =>
    `${localizedItemName(zhName, enName, language)} ×${count}`;
  return {
    goldFish: `${named('金鳟', 'Golden Rainbow Trout', 2)}${separator}${named('红鲑', 'Sockeye Salmon', 1)}`,
    purpleFish: named('虹鳟', 'Rainbow Trout', 7),
  };
}

/** Static samples stay for zh-CN and en-US. Other UI languages compose the same shape from the dictionary. */
function composedPreview(
  language: string,
  detailLevel: 'compact' | 'detailed',
  includeFishingStats: boolean,
  event: 'progress' | 'failure',
): ReportSample {
  const t = i18n.getFixedT(language);
  const lines = [
    t(event === 'progress'
      ? 'notificationReport.previewSampleProgressTime'
      : 'notificationReport.previewSampleFailureTime'),
  ];
  if (event === 'failure' && detailLevel === 'compact') {
    lines.push(
      t('notificationReport.previewSampleSucceededRatio'),
      t('notificationReport.previewSampleFailedJobs'),
    );
  }
  if (event === 'failure' && detailLevel === 'detailed') {
    lines.push(
      t('notificationReport.previewSampleConfirmed'),
      t('notificationReport.previewSampleSucceededJobs'),
      t('notificationReport.previewSampleFailedDetail'),
      t('notificationReport.previewSampleCheckHistory'),
    );
  }
  if (includeFishingStats) {
    lines.push(detailLevel === 'compact'
      ? t('notificationReport.previewSampleFishingCompact')
      : t('notificationReport.previewSampleFishingDetailed', sampleFish(language)));
  }
  lines.push(t('notificationReport.reportSignOff'));
  return {
    title: t(event === 'progress'
      ? 'notificationReport.previewSampleProgressTitle'
      : 'notificationReport.previewSampleFailureTitle'),
    content: lines.join('\n'),
  };
}

export function reportPreview(
  language: string | undefined,
  detailLevel: 'compact' | 'detailed',
  includeFishingStats: boolean,
  event: 'progress' | 'failure' = 'failure',
): ReportSample {
  const resolved = uiLanguage(language);
  if (resolved === 'zh-CN' || resolved === 'en-US') {
    const key = `${event}/${resolved}/${detailLevel}/${includeFishingStats ? 'with' : 'without'}` as const;
    return examples[key];
  }
  return composedPreview(resolved, detailLevel, includeFishingStats, event);
}

/** Catch-notification sample language. Every supported UI language has its own copy. */
export function catchPreviewLanguage(language: string) {
  return uiLanguage(language);
}

export function reportMarkdownPreview({ title, content }: { title: string; content: string }) {
  const escape = (text: string) => text.replace(/[\\*_{}\[\]()#+!|<>]/g, character => '\\' + character);
  return `**${escape(title)}**\n\n${escape(content)}`;
}
