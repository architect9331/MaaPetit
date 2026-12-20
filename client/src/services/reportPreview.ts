import i18n, { uiLanguage } from '@/i18n';
import { localizedItemName } from '@/utils/handbook';
import { reportPreview as render } from '@/notifications/reportPreview';

export { reportMarkdownPreview } from '@/notifications/reportPreview';
export { uiLanguage as catchPreviewLanguage } from '@/i18n';

function sampleFish(language: string) {
  const separator = i18n.getFixedT(language)('residentAssist.itemSeparator');
  const named = (zhName: string, enName: string, count: number) =>
    `${localizedItemName(zhName, enName, language)} ×${count}`;
  return {
    goldFish: `${named('金鳟', 'Golden Rainbow Trout', 2)}${separator}${named('红鲑', 'Sockeye Salmon', 1)}`,
    purpleFish: named('虹鳟', 'Rainbow Trout', 7),
  };
}

export function reportPreview(
  language: string | undefined,
  detailLevel: 'compact' | 'detailed',
  includeFishingStats: boolean,
  event: 'tree' | 'progress' | 'failure' = 'failure',
) {
  const resolved = uiLanguage(language);
  const translate = i18n.getFixedT(resolved);
  return render({
    language: resolved,
    date: '12-16',
    fish: sampleFish(resolved),
    t: (key, values) => translate(key, values),
  }, detailLevel, includeFishingStats, event);
}
