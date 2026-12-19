import { describe, expect, it } from 'vitest';
import { filterSettings, searchable, type SettingsIndex } from '../src/components/settings/searchIndex';

const index: SettingsIndex = new Map([
  ['appearance', { page: searchable('外观'), entries: [{ key: 'theme', text: searchable('主题') }] }],
  ['engine', { page: searchable('游戏画面'), entries: [{ key: 'hdr', text: searchable('HDR 亮度') }] }],
  ['update', { page: searchable('更新与网络'), entries: [
    { key: 'settings.cards.downloadAcceleration', text: searchable('下载加速与镜像源') },
    { key: 'extraSettings.customMirrorsTitle', text: searchable('自定义 GitHub 镜像站') },
  ] }],
  ['storage', { page: searchable('数据与隐私'), entries: [
    { key: 'settings.cards.storageAndLogs', text: searchable('存储与日志') },
    { key: 'debug.exportLogs', text: searchable('导出日志') },
    { key: 'debug.clearCache', text: searchable('清理缓存') },
  ] }],
]);

describe('live settings search', () => {
  it.each(['zhuti', 'zt', '主题'])('matches %s', query => {
    expect(filterSettings(index, query)).toEqual(new Map([['appearance', new Set(['theme'])]]));
  });

  it('matches normalized terms across a page and its controls', () => {
    expect(filterSettings(index, '游戏  ｈＤＲ')).toEqual(new Map([['engine', new Set(['hdr'])]]));
    expect(filterSettings(index, '游戏 主题').size).toBe(0);
  });

  it('keeps section-only matches distinct from missing sections', () => {
    expect(filterSettings(index, '隐私')).toEqual(new Map([['storage', new Set()]]));
  });

  it('prefers the mirror editor over its heading when both match', () => {
    expect(filterSettings(index, '镜像').get('update')).toEqual(new Set(['extraSettings.customMirrorsTitle']));
    expect(filterSettings(index, '加速').get('update')).toEqual(new Set(['settings.cards.downloadAcceleration']));
  });

  it('does not expand unrelated rows when a heading and a control both match', () => {
    expect(filterSettings(index, '日志').get('storage')).toEqual(new Set(['debug.exportLogs']));
    expect(filterSettings(index, '存储').get('storage')).toEqual(new Set(['settings.cards.storageAndLogs']));
  });
});
