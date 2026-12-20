import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('../src/maapetit.css', import.meta.url), 'utf8');
const stats = readFileSync(new URL('../src/components/TaskStatsPage.tsx', import.meta.url), 'utf8');

describe('statistics page wide-screen content limit', () => {
  it('caps the statistics content at 1280px and centers it', () => {
    expect(css).toMatch(
      /\.mp-stats-scroll > \*\s*\{[^}]*width:\s*100%;[^}]*max-width:\s*1280px;[^}]*margin-inline:\s*auto;/s,
    );
  });

  it('keeps the cap outside @layer components so Tailwind utilities cannot win', () => {
    const layerEnd = css.indexOf('} /* end @layer components */');
    expect(layerEnd).toBeGreaterThan(0);
    expect(css.indexOf('.mp-stats-scroll > *')).toBeGreaterThan(layerEnd);
  });

  it('marks the stats page so its header and report toolbar share the content column', () => {
    expect(stats).toContain('className="mp-stats-layout">');
    // 内容滚动区仍只由一处 mp-stats-scroll 标记。
    expect(stats.match(/mp-stats-scroll/g)).toHaveLength(1);
    expect(stats).toMatch(/className="[^"]*mp-stats-scroll[^"]*grow[^"]*"/);
  });

  it('aligns the page header and toolbar to the 1280px column without narrowing the header itself', () => {
    expect(css).toMatch(
      /\.mp-stats-layout > \.mp-page-toolbar\s*\{[^}]*padding-inline:\s*max\(var\(--mp-stats-inset\),\s*calc\(\(100% - 1280px\) \/ 2\)\);/s,
    );
    expect(css).toMatch(
      /\.mp-stats-layout > \.mp-page-header\s*\{[^}]*padding-left:\s*max\(var\(--mp-stats-inset\),\s*calc\(\(100% - 1280px\) \/ 2\)\)\s*!important;[^}]*padding-right:\s*max\([^}]*--mp-stats-inset[^}]*--mp-caption-space[^}]*\)\s*!important;/s,
    );
    // 页头只改内缩、不设 max-width，毛玻璃背景继续整行铺满。
    expect(css).not.toMatch(/\.mp-stats-layout\s*>\s*\.mp-page-header\s*\{[^}]*max-width:/s);
    // 对齐规则必须留在 @layer components 里，才能压过平台窗口按钮避让规则。
    const layerStart = css.indexOf('@layer components {');
    const layerEnd = css.indexOf('} /* end @layer components */');
    expect(css.indexOf('.mp-stats-layout > .mp-page-header')).toBeGreaterThan(layerStart);
    expect(css.indexOf('.mp-stats-layout > .mp-page-header')).toBeLessThan(layerEnd);
    // 仅统计页使用这些规则，不能影响其他页头。
    expect(stats.match(/mp-stats-layout/g)).toHaveLength(1);
    expect(css.match(/\.mp-stats-layout/g)?.length ?? 0).toBeGreaterThan(0);
    expect(css).not.toMatch(/\.mp-page-header\s*\{[^}]*max-width:\s*1280px/);
    // 顶部横幅存在时右内缩回落，不再为窗口按钮预留 caption 空间。
    expect(css).toMatch(
      /\.mp-shell-banners:not\(:empty\) ~ \* \.mp-page\.mp-stats-layout > \.mp-page-header\s*\{[^}]*padding-right:\s*max\(\s*var\(--mp-stats-inset\),\s*calc\(\(100% - 1280px\) \/ 2\)\s*\)\s*!important;/s,
    );
  });
});
