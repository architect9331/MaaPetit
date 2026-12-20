import examples from './reportExamples.json';

export interface ReportPreviewExample {
  title: string;
  content: string;
  markdown?: string;
}

export interface PreviewContext {
  language: string;
  date: string;
  fish: { goldFish: string; purpleFish: string };
  t: (key: string, values?: Record<string, string>) => string;
}

/** Static samples stay for zh-CN and en-US. Other UI languages compose the same shape from the dictionary. */
function composedPreview(
  { t, fish }: PreviewContext,
  detailLevel: 'compact' | 'detailed',
  includeFishingStats: boolean,
  event: 'progress' | 'failure',
): ReportPreviewExample {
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
      : t('notificationReport.previewSampleFishingDetailed', fish));
  }
  lines.push(t('notificationReport.reportSignOff'));
  return {
    title: t(event === 'progress'
      ? 'notificationReport.previewSampleProgressTitle'
      : 'notificationReport.previewSampleFailureTitle'),
    content: lines.join('\n'),
  };
}

const EN_SAMPLE_FISH_NAMES: readonly [string, string][] = [
  ['金鳟', 'Golden Rainbow Trout'],
  ['红鲑', 'Sockeye Salmon'],
  ['虹鳟', 'Rainbow Trout'],
];

function localizeEnExample(sample: ReportPreviewExample): ReportPreviewExample {
  const replace = (text: string) =>
    EN_SAMPLE_FISH_NAMES.reduce((acc, [zh, en]) => acc.replaceAll(zh, en), text);
  return {
    title: sample.title,
    content: replace(sample.content),
    ...(sample.markdown !== undefined ? { markdown: replace(sample.markdown) } : {}),
  };
}

function sample(
  context: PreviewContext,
  detailLevel: 'compact' | 'detailed',
  includeFishingStats: boolean,
  event: 'tree' | 'progress' | 'failure' = 'failure',
): ReportPreviewExample {
  const { language: resolved, t } = context;
  if (event === 'tree') {
    if (resolved === 'zh-CN' || resolved === 'en-US') return examples[`tree/${resolved}`];
    return { title: t('notificationReport.treePreview'), content: t('notificationReport.treeSample') };
  }
  if (resolved === 'zh-CN' || resolved === 'en-US') {
    const key = `${event}/${resolved}/${detailLevel}/${includeFishingStats ? 'with' : 'without'}` as const;
    return resolved === 'en-US' ? localizeEnExample(examples[key]) : examples[key];
  }
  return composedPreview(context, detailLevel, includeFishingStats, event);
}

// The fixture and translated examples share the same reference calendar day.
export function reportPreview(
  context: PreviewContext,
  detail: 'compact' | 'detailed',
  includeStats: boolean,
  event: 'tree' | 'progress' | 'failure' = 'failure',
): ReportPreviewExample {
  const example = sample(context, detail, includeStats, event);
  const dated = (text: string) => text.replaceAll('12-16', context.date);
  return {
    title: dated(example.title),
    content: dated(example.content),
    ...(example.markdown !== undefined ? { markdown: dated(example.markdown) } : {}),
  };
}

// Mirrors maapetit_notification::markdown_escape: inline markers are always escaped,
// while block markers (#, +, -, >) are only escaped at the start of a line.
function escapeMarkdown(text: string): string {
  let result = '';
  let lineStart = true;
  for (const ch of text) {
    if ((lineStart && '#+->'.includes(ch)) || '\\*_{}[]!|<`~'.includes(ch)) {
      result += '\\';
    }
    result += ch;
    lineStart = ch === '\n' || (lineStart && ch === ' ');
  }
  return result;
}

export function reportMarkdownPreview({ title, content, markdown }: ReportPreviewExample) {
  if (markdown !== undefined) return markdown;
  return `**${escapeMarkdown(title)}**\n\n${escapeMarkdown(content)}`;
}
