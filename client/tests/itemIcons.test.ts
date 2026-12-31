import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import paths from '../src/data/aggregatorWikiIcons.json';
import { itemIconUrl, pictureOf, pictureUnder, PICTURED_NAMES, WIKI_ICON_BASE, WIKI_ICON_PATH } from '../src/components/items/itemIcons';

describe('Wiki index provenance and path safety', () => {
  it('uses only relative CDN paths, with no BOM, binary data or forbidden metadata', () => {
    const file = readFileSync(new URL('../src/data/aggregatorWikiIcons.json', import.meta.url));
    expect([...file.subarray(0, 3)]).not.toEqual([0xef, 0xbb, 0xbf]);
    expect(Object.keys(paths).length).toBeGreaterThan(3500);
    for (const [name, path] of Object.entries(paths)) {
      expect(WIKI_ICON_PATH.test(path), name).toBe(true);
      expect(name).not.toMatch(/^(友邻故事|历程图标|插画|Bg|立绘|图标|Img|Xbgd|动作[:：])/i);
      expect(name).toMatch(/[^\x00-\x7f]/);
    }
  });
  it('selects the bare 256px pepper and requested seed instead of crop/recipe prefixed art', () => {
    expect(paths['辣椒']).toBe('3/3c/654s6pol7k2y0jbp01uf3scrxpr61z4.png');
    expect(paths['辣椒']).not.toBe('9/97/swbrv6hunqcaj91x3mejds0llc8vjde.png');
    expect(paths['塔法花树种子']).toBe('e/e7/p9un5b57a3crp8niuatl4m12wrwsj3c.png');
    expect(paths['烈火萝萝']).toBe('0/00/ra0onor7wibrdx3ui6ygeexwgj8ya5u.png');
  });
});
describe('the picture of a thing by its name', () => {
  it('is asked of the host, with the wiki behind it', () => {
    expect(pictureUnder('原木')).toEqual({ label: '原木', url: itemIconUrl('/api', '原木', paths['原木']), fallbackUrl: WIKI_ICON_BASE + paths['原木'] });
  });
  it('is that of a flower also without its colour, and never one for a whole kind', () => {
    expect([pictureOf('雏菊')?.label, pictureOf('绿色向日葵')?.label]).toEqual(['黄雏菊', '绿向日葵']);
    expect([pictureUnder('雏菊'), pictureOf('种子'), pictureOf('家具'), pictureOf('没有的东西')]).toEqual([undefined, undefined, undefined, undefined]);
    expect(PICTURED_NAMES).toContain('原木');
    expect(PICTURED_NAMES).not.toContain('材料');
  });
});
