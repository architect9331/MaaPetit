import { pictureUnder, type ItemPicture } from './itemIcons';

const plantNames = new Set([
  '银杏树', '栀子花丛', '杜鹃花丛', '龙血树', '仙人掌', '迎客松', '沙漠玫瑰丛', '鹤望兰丛', '南天竹丛',
]);

export function resolveHandbookIcon(name: string): ItemPicture | null {
  const normalized = name.normalize('NFKC').trim();
  if (!normalized) return null;
  const alias = normalized === '紫紫罗兰' ? '紫罗兰'
    : /^(?:白|紫|嫣红|炽橙|奶桃|霞粉|绮霞|黄)马齿苋$/.test(normalized)
      ? normalized.replace('马齿苋', '大花马齿苋')
      : plantNames.has(normalized) ? `${normalized}种子` : normalized;

  for (const label of [normalized, alias, normalized.replaceAll('色', ''), `${normalized}种子`]) {
    const picture = pictureUnder(label);
    if (picture) return picture;
  }
  return null;
}
