import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const stats = readFileSync(
  new URL('../src/components/TaskStatsPage.tsx', import.meta.url),
  'utf8',
);

const toolbarStart = stats.indexOf('<PageToolbar');
const toolbarEnd = stats.indexOf('</PageToolbar>', toolbarStart);
const toolbar = stats.slice(toolbarStart, toolbarEnd);
const header = stats.slice(stats.indexOf('<PageHeader'), stats.indexOf('{reportToolbar}'));

describe('statistics toolbar layout', () => {
  it('wraps toolbar groups instead of clipping them behind horizontal scrolling', () => {
    expect(stats).toContain(
      '<PageToolbar className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">',
    );
    expect(toolbar).toContain('ml-auto flex min-w-0 max-w-full flex-wrap');
    expect(toolbar).not.toContain('overflow-x-auto');
    expect(toolbar).not.toContain('flex-nowrap items-center gap-2 overflow');
  });

  it('separates the account selector from the report-kind rail with a divider', () => {
    const accountAt = toolbar.indexOf("t('stats.page.header.switchAccount')");
    const dividerAt = toolbar.indexOf('bg-border-strong/70');
    const railAt = toolbar.indexOf('testId="stats-report-tab-rail"');
    expect(accountAt).toBeGreaterThanOrEqual(0);
    expect(dividerAt).toBeGreaterThan(accountAt);
    expect(railAt).toBeGreaterThan(dividerAt);
    expect(toolbar.slice(dividerAt, railAt)).toContain('sm:min-w-[140px] sm:flex-1');
    expect(toolbar).toContain('flex-col items-start gap-2 sm:flex-row');
    expect(toolbar).toContain("'sm:inline-block' : 'lg:inline-block'");
    // The trigger keeps enough room for the full UID label instead of clipping to "U… (".
    expect(toolbar).not.toContain('w-[128px]');
    expect(toolbar).toContain('sm:w-[208px] xl:w-[248px]');
  });

  it('keeps the secondary destructive actions in the toolbar action cluster, not the window title bar', () => {
    expect(header).not.toContain('actions=');
    expect(toolbar).toContain('items={headerMenuItems}');
    const refreshAt = toolbar.indexOf("ariaLabel={t('stats.page.header.refresh')}");
    const moreAt = toolbar.indexOf('items={headerMenuItems}');
    expect(refreshAt).toBeGreaterThanOrEqual(0);
    expect(moreAt).toBeGreaterThan(refreshAt);
    expect(toolbar.lastIndexOf('<ActionMenu', moreAt)).toBeGreaterThanOrEqual(0);
  });
});
