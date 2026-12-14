import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('../src/maapetit.css', import.meta.url), 'utf8');
const minimap = readFileSync(
  new URL('../src/components/MinimapToolbarButtons.tsx', import.meta.url),
  'utf8',
);
const schedule = readFileSync(
  new URL('../src/components/toolbar/ScheduleButton.tsx', import.meta.url),
  'utf8',
);
const toolbar = readFileSync(new URL('../src/components/Toolbar.tsx', import.meta.url), 'utf8');
const workspace = readFileSync(
  new URL('../src/components/shell/DesktopMainWorkspace.tsx', import.meta.url),
  'utf8',
);

describe('narrow desktop header action collapse', () => {
  it('defines the shared visually-hidden label at the minimap lg breakpoint', () => {
    expect(css).toMatch(
      /@media\s*\(max-width:\s*1023px\)\s*\{\s*\.mp-header-action-label\s*\{[^}]*position:\s*absolute;[^}]*width:\s*1px;[^}]*height:\s*1px;[^}]*overflow:\s*hidden;[^}]*clip:\s*rect\(0,\s*0,\s*0,\s*0\);[^}]*white-space:\s*nowrap;/s,
    );
  });

  it('uses the shared label for minimap, schedule, and start/stop desktop header buttons', () => {
    expect(minimap).toContain("desktopHeaderMode ? 'mp-header-action-label' : 'hidden md:inline'");
    expect(schedule).toContain('className="tabular-nums mp-header-action-label"');
    expect(schedule).not.toContain('hidden @[420px]:inline sm:inline');
    expect(toolbar).toContain("desktopHeaderMode && !isMobile && 'mp-header-action-label'");
    expect(toolbar).toContain("desktopHeaderMode && isMobile && 'truncate min-w-0'");
  });

  it('uses the shared label for the new-flow and recently-closed header buttons', () => {
    expect(workspace).toContain(
      '<span className="mp-header-action-label">\n                    {t(\'redesign.nav.newInstance\', \'新建自动流\')}\n                  </span>',
    );
    expect(workspace).toContain(
      '<span className="mp-header-action-label">\n                    {t(\'recentlyClosed.title\', \'最近关闭\')}\n                  </span>',
    );
  });

  it('keeps tooltips for the icon-only header controls', () => {
    expect(minimap).toContain('title={toggleTitle}');
    expect(schedule).toContain('title={titleText}');
    expect(toolbar).toContain('title={getButtonTitle() ?? startStopLabel}');
  });
});
