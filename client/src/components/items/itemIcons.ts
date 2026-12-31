/**
 * The picture that a thing has by its name, for every page. `ItemIcon` shows it, and `HandbookItemIcon` that of a thing in a handbook,
 * which goes by a few names more (`handbookIcons`). The pictures are those of the wiki: the host fetches each once and keeps it, and a
 * browser asks the wiki itself when the host has none.
 */
import iconPaths from '@/data/aggregatorWikiIcons.json';
import { getApiBase } from '@/utils/hostClient';
import { isTauri } from '@/utils/paths';
import { convertFileSrc } from '@tauri-apps/api/core';

export interface ItemPicture { label: string; url: string; fallbackUrl: string }

export const WIKI_ICON_BASE = 'https://patchwiki.biligame.com/images/xbgd/';
export const WIKI_ICON_PATH = /^[0-9a-f]\/[0-9a-f]{2}\/[A-Za-z0-9_-]+\.(?:png|webp|jpe?g)$/;

const paths: Readonly<Record<string, string>> = iconPaths;
const has = (names: Readonly<Record<string, string>>, name: string) => Object.prototype.hasOwnProperty.call(names, name);

/** Words for a whole kind: a picture under one of them would say that it is one certain thing */
const genericNames = new Set(['种子', '家具', '服饰', '物品', '围栏', '连衣裙', '连体裤', '材料', '菜品', '菜谱', '秘方', '图纸', '商品', '食物']);
/** The names that pictures stand under, for whoever looks for them in a text */
export const PICTURED_NAMES: readonly string[] = Object.keys(paths).filter((name) => !genericNames.has(name));

/** A name without the spaces and the wide letters that somebody typed into it */
export const tidyName = (name: string) => name.normalize('NFKC').trim().replace(/\s+/g, ' ');

export function itemIconUrl(base: string, label: string, path: string): string {
  const endpoint = isTauri() ? convertFileSrc('item', 'mp-icon') : `${base}/aggregator/icon`;
  // Another picture under the same name has another file, and is not taken for the one that was kept
  const version = path.slice(path.lastIndexOf('/') + 1).split('.')[0].slice(0, 8);
  return `${endpoint}?name=${encodeURIComponent(label)}&v=${version}`;
}

/** The picture that stands under just this name */
export function pictureUnder(label: string): ItemPicture | undefined {
  const path = has(paths, label) && !genericNames.has(label) ? paths[label] : '';
  if (!WIKI_ICON_PATH.test(path)) return undefined;
  const base = typeof window === 'undefined' || !window.location ? '/api' : getApiBase();
  return { label, url: itemIconUrl(base, label, path), fallbackUrl: WIKI_ICON_BASE + path };
}

/** A flower without its colour is shown in the one that is meant most often */
const flowerColours: Readonly<Record<string, string>> = {
  '雏菊': '黄雏菊', '月季': '粉月季', '百合': '白百合', '帝王花': '红帝王花', '向日葵': '黄向日葵', '朱顶红': '红朱顶红', '矮牵牛': '白矮牵牛',
};

/** The picture of a thing by its name; a flower may be named without its colour, or with 色 in it */
export function pictureOf(name: string): ItemPicture | undefined {
  return pictureUnder(name)
    ?? pictureUnder(has(flowerColours, name) ? flowerColours[name] : name.replace(/色(?=雏菊|月季|百合|帝王花|向日葵|朱顶红|矮牵牛)/g, ''));
}

/** Kinds that a task or a recipe names, and which one stands for it */
export const STRUCTURED_ITEM_ALIASES: Readonly<Record<string, string>> = {
  '海鱼': '蓝鳍金枪鱼',
  '淡水鱼': '虹鳟',
  '任意鱼类': '红月雷龙',
  '虾类': '天使红虾',
  '贝类': '油画海扇蛤',
  '龙虾': '波纹龙虾',
  '蘑菇': '平菇',
  '水果类': '草莓',
  '鲜花': '黄雏菊',
  '香槟雏菊': '淡粉雏菊',
  '小丽花': '淡粉小丽花',
  '风铃草': '淡蓝风铃草',
  '美人蕉': '红美人蕉',
  '大花马齿苋': '白大花马齿苋',
  '百子莲': '紫百子莲',
  '冰凌花': '浅蓝冰凌花',
};

/** The picture of what a task, a recipe or a crop is called there. Never guessed from a part of the name */
export function resolveExactItemIcon(rawName: string): ItemPicture | undefined {
  const name = tidyName(rawName).slice(0, 128);
  return pictureOf(name) ?? (has(STRUCTURED_ITEM_ALIASES, name) ? pictureOf(STRUCTURED_ITEM_ALIASES[name]) : undefined);
}

/** Invoked only after the local HTTP image fails. No work happens during matching. */
export function tryIconFallback(image: HTMLImageElement, icon: ItemPicture): boolean {
  // The native protocol already tries both the disk cache and the Wiki.
  if (isTauri() || image.dataset.fallbackAttempted) return false;
  image.dataset.fallbackAttempted = 'true';
  image.src = icon.fallbackUrl;
  return true;
}
