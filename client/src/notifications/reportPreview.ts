import examples from './reportExamples.json';

interface ReportPreviewExample {
  title: string;
  content: string;
  markdown: string;
}

const EN_SAMPLE_FISH_NAMES: readonly [string, string][] = [
  ['金鳟', 'Golden Rainbow Trout'],
  ['红鲑', 'Sockeye Salmon'],
  ['虹鳟', 'Rainbow Trout'],
];

function localizeFishNames(text: string) {
  return EN_SAMPLE_FISH_NAMES.reduce((acc, [zh, en]) => acc.replaceAll(zh, en), text);
}

function localizeEnExample(sample: ReportPreviewExample): ReportPreviewExample {
  return {
    title: sample.title,
    content: localizeFishNames(sample.content),
    markdown: localizeFishNames(sample.markdown),
  };
}

// The Rust renderer verifies these sanitized samples, including QQ Markdown.
export function reportPreview(
  language: 'zh-CN' | 'en-US',
  detail: 'compact' | 'detailed',
  includeStats: boolean,
  event: 'tree' | 'progress' | 'failure' = 'failure',
): ReportPreviewExample {
  if (event === 'tree') return examples[`tree/${language}`];
  const example = examples[`${event}/${language}/${detail}/${includeStats ? 'with' : 'without'}`];
  return language === 'en-US' ? localizeEnExample(example) : example;
}
