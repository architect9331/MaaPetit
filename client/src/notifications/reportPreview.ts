import examples from './reportExamples.json';

export interface ReportPreviewExample {
  title: string;
  content: string;
  markdown?: string;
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
