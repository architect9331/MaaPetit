import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import paths from '../src/data/aggregatorWikiIcons.json';
import { itemIconUrl, WIKI_ICON_BASE, WIKI_ICON_PATH } from '../src/components/items/itemIcons';
import { listingIcons } from '../src/features/aggregator/listingIcons';
import { AggregatorItemVisual, getItemVisualLayout } from '../src/features/aggregator/AggregatorItemVisual';

const state = vi.hoisted(() => ({ failed: new Set<string>(), update: vi.fn() }));
vi.mock('react', async importOriginal => {
  const actual = await importOriginal<typeof import('react')>();
  return { ...actual, useState: (initial: unknown) => initial instanceof Function ? [state.failed, state.update] : actual.useState(initial as never) };
});
const labels = (name: string) => listingIcons('shop', name).map(icon => icon.label);
describe('four-stage controlled item matching', () => {
  it.each([
    ['塔法花树种子', ['塔法花树种子']], ['紫色创可贴 150', ['紫色创可贴']],
    ['复古绿色风衣￥900', ['复古绿色风衣']], ['原木3r/个', ['原木']],
    ['碎木（说明文字）', ['碎木']], ['求石英*5', ['石英']],
    ['问苗六级，黄瓜种子，草莓种子', ['黄瓜种子', '草莓种子']],
    ['烈火萝萝、酥脆茄盒、果味爆米花', ['烈火萝萝', '酥脆茄盒', '果味爆米花']],
    ['1水稻1小麦或者做好的菜品也可', ['水稻', '小麦']],
  ])('matches %s in source order without overlapping shorter names', (input, expected) => {
    expect(labels(input as string)).toEqual(expected);
  });
  it('preserves merged crop order and flower aliases/color normalization', () => {
    expect(listingIcons('vegetable_price', { crops: [{ crop: '辣椒' }, { crop: '水稻' }] }).map(i => i.label)).toEqual(['辣椒', '水稻']);
    expect(listingIcons('featured_flower', { flower: '绿色向日葵' })[0].label).toBe('绿向日葵');
    expect(listingIcons('featured_flower', { flower: '白色矮牵牛' })[0].label).toBe('白矮牵牛');
    for (const [flower, name] of Object.entries({ 雏菊: '黄雏菊', 月季: '粉月季', 百合: '白百合', 帝王花: '红帝王花', 向日葵: '黄向日葵', 朱顶红: '红朱顶红', 矮牵牛: '白矮牵牛' })) expect(listingIcons('featured_flower', { flower })[0].label).toBe(name);
  });
  it.each(['互刷寄售架次数', '求好友互赞', '种子', '家具', '服饰', '围栏', '连衣裙', '连体裤', '物品', 'unknown item', 'https://evil.example/a.png'])('does not infer generic/social/unknown icons for %s', input => {
    expect(labels(input)).toEqual([]);
  });
  it('returns local-first safe URLs, deduplicates repeats and isolates cached results from callers', () => {
    const first = listingIcons('wanted', '原木、原木、水稻');
    expect(first.map(i => i.label)).toEqual(['原木', '水稻']);
    expect(first.every(i => i.url === itemIconUrl('/api', i.label, paths[i.label as keyof typeof paths]))).toBe(true);
    expect(first.every(i => i.fallbackUrl.startsWith(WIKI_ICON_BASE) && WIKI_ICON_PATH.test(i.fallbackUrl.slice(WIKI_ICON_BASE.length)))).toBe(true);
    first[0].label = 'mutated'; expect(listingIcons('wanted', '原木、原木、水稻')[0].label).toBe('原木');
  });
});
describe('large card/list visual and error fallback', () => {
  const icons = listingIcons('shop', '小麦、水稻、辣椒、原木、石英、碎木');
  it('uses one, two, three/four and overflow layouts with accessible lazy images', () => {
    for (const count of [1, 2, 3, 4, 6]) {
      state.failed = new Set();
      const html = renderToStaticMarkup(createElement(AggregatorItemVisual, { icons: icons.slice(0, count) }));
      expect(html).toContain('loading="lazy"'); expect(html).toContain('decoding="async"'); expect(html).toContain('referrerPolicy="no-referrer"');
      expect(html).toContain('w-[72px] h-[72px] rounded-panel p-1');
      if (count === 1) expect(html).toContain('w-full h-full');
      expect(html.match(/<img/g)).toHaveLength(count > 4 ? 3 : count);
      if (count === 6) expect(html).toContain('+3');
      if (count === 3) expect(html).toContain('col-span-2 justify-self-center');
    }
    const listHtml = renderToStaticMarkup(createElement(AggregatorItemVisual, { icons: icons.slice(0, 1), variant: 'list' }));
    expect(listHtml).toContain('w-full h-full');
    const listTwoHtml = renderToStaticMarkup(createElement(AggregatorItemVisual, { icons: icons.slice(0, 2), variant: 'list' }));
    expect(listTwoHtml.match(/<img/g)).toHaveLength(2);
    expect(getItemVisualLayout(icons, 'list').shown).toHaveLength(3);
    expect(getItemVisualLayout(icons, 'list').remaining).toBe(3);
  });
  it('onError tries fallback once, then hides failed images and falls back to neutral card placeholder or empty list slot', async () => {
    state.failed = new Set(); state.update.mockClear();
    const tree = AggregatorItemVisual({ icons });
    const images = tree!.props.children[0];
    const target = { hidden: false, isConnected: true, src: icons[0].url, dataset: {} as Record<string, string> };
    await images[0].props.onError({ currentTarget: target });
    expect(target.dataset.fallbackAttempted).toBe('true');
    expect(target.src).toBe(icons[0].fallbackUrl);
    expect(target.hidden).toBe(false);
    await images[0].props.onError({ currentTarget: target });
    expect(target.hidden).toBe(true);
    const next = state.update.mock.calls[0][0](new Set()); expect(next.has(icons[0].url)).toBe(true);
    state.failed = new Set(icons.map(i => i.url));
    expect(renderToStaticMarkup(createElement(AggregatorItemVisual, { icons }))).toContain('data-item-visual-empty="true"');
    expect(renderToStaticMarkup(createElement(AggregatorItemVisual, { icons, variant: 'list' }))).toBe('');
    state.failed = new Set();
    expect(renderToStaticMarkup(createElement(AggregatorItemVisual, { icons: [] }))).toContain('data-item-visual-empty="true"');
    expect(renderToStaticMarkup(createElement(AggregatorItemVisual, { icons: [], variant: 'list' }))).toBe('');
  });
});
