import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('../src/maapetit.css', import.meta.url), 'utf8');
const shell = readFileSync(
  new URL('../src/components/shell/ShellContext.tsx', import.meta.url),
  'utf8',
);
const sidebar = readFileSync(
  new URL('../src/components/shell/DesktopSidebar.tsx', import.meta.url),
  'utf8',
);
const statusBar = readFileSync(
  new URL('../src/components/shell/StatusBar.tsx', import.meta.url),
  'utf8',
);
const connectPopover = readFileSync(
  new URL('../src/components/shell/ConnectPopover.tsx', import.meta.url),
  'utf8',
);

const SRC_DIR = fileURLToPath(new URL('../src/', import.meta.url));

function listSourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return listSourceFiles(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

const LOCALE_FILES = ['zh-CN', 'en-US', 'zh-TW', 'ja-JP', 'ko-KR'] as const;

describe('desktop navigation collapse', () => {
  it('defines the collapsed width and hover-revealed seam handle styles', () => {
    expect(css).toMatch(/--mp-sidebar-collapsed-width:\s*56px;/);
    expect(css).toMatch(/\.mp-sidebar-toggle-zone\s*\{[^}]*left:\s*100%;[^}]*width:\s*12px;/s);
    expect(css).toMatch(/\.mp-sidebar-toggle\s*\{[^}]*opacity:\s*0;[^}]*pointer-events:\s*none;/s);
    expect(css).toMatch(
      /\.mp-sidebar-toggle-zone:hover\s+\.mp-sidebar-toggle,\s*\.mp-sidebar-toggle-zone:focus-within\s+\.mp-sidebar-toggle\s*\{[^}]*opacity:\s*1;/s,
    );
    expect(css).toMatch(
      /@media\s*\(any-hover:\s*none\)\s*\{\s*\.mp-sidebar-toggle\s*\{[^}]*opacity:\s*1;/s,
    );
  });

  it('does not change the seam handle or sidebar geometry by window width', () => {
    expect(css).not.toContain('[data-narrow');
    expect(css).not.toContain('[data-overlay');
  });

  it('uses the breakpoint only for automatic collapse and lets manual toggles override it', () => {
    expect(shell).toContain("export const NAV_AUTO_COLLAPSE_QUERY = '(max-width: 1023px)';");
    expect(shell).toContain('const autoCollapsed = useMediaQuery(NAV_AUTO_COLLAPSE_QUERY);');
    expect(shell).toContain('const [sidebarCollapsed, setSidebarCollapsed] = useState(autoCollapsed);');
    expect(shell).toMatch(
      /useEffect\(\(\) => \{\s*setSidebarCollapsed\(autoCollapsed\);\s*\}, \[autoCollapsed\]\);/,
    );
    expect(shell).toMatch(
      /const toggleSidebarCollapsed = useCallback\(\s*\(\) => setSidebarCollapsed\(\(prev\) => !prev\),\s*\[\],\s*\);/,
    );
    for (const removed of [
      'narrowNav',
      'sidebarExpandedOverlay',
      'setSidebarExpandedOverlay',
      'setManualCollapsed',
      'NARROW_NAV_QUERY',
    ]) {
      expect(shell).not.toContain(removed);
    }
  });

  it('no longer ships the mobile drawer state or the hamburger trigger', () => {
    for (const removed of ['mobileDrawerOpen', 'setMobileDrawerOpen', 'toggleMobileDrawer']) {
      expect(shell).not.toContain(removed);
    }
    expect(sidebar).not.toContain('createPortal');
    expect(sidebar).not.toContain('mobile-nav-drawer');
    expect(sidebar).not.toContain('mobile-sidebar-autoflow-entry');

    const triggerPath = join(SRC_DIR, 'components/shell/MobileNavTrigger.tsx');
    expect(existsSync(triggerPath)).toBe(false);

    const offenders = listSourceFiles(SRC_DIR)
      .filter((file) => readFileSync(file, 'utf8').includes('MobileNavTrigger'))
      .map((file) => relative(SRC_DIR, file));
    expect(offenders).toEqual([]);
  });

  it('keeps one inline sidebar with no narrow-window overlay panel', () => {
    expect(sidebar).toContain('id="desktop-sidebar"');
    expect(sidebar).toContain("data-collapsed={collapsed ? 'true' : 'false'}");
    expect(sidebar).toContain("? 'w-[var(--mp-sidebar-collapsed-width)]'");
    expect(sidebar).toContain(": 'w-[var(--mp-sidebar-width)]'");
    expect(sidebar).toContain('const collapsed = sidebarCollapsed;');
    for (const removed of [
      'data-narrow',
      'data-overlay',
      'useModalFocusTrap',
      'fixed inset-0 z-0 bg-black/25',
      'absolute inset-y-0 left-0 z-10 w-[var(--mp-sidebar-width)]',
      'role={overlayOpen ?',
    ]) {
      expect(sidebar).not.toContain(removed);
    }
  });

  it('keeps the seam toggle and localizes both of its directions', () => {
    expect(sidebar).toContain('const {');
    expect(sidebar).toMatch(/navigateRootPage,\s*sidebarCollapsed,\s*toggleSidebarCollapsed,/);
    expect(sidebar).toContain('<div className="mp-sidebar-toggle-zone">');
    expect(sidebar).toContain('data-testid="sidebar-collapse-toggle"');
    expect(sidebar).toContain("t('redesign.nav.expandSidebar', '展开侧边栏')");
    expect(sidebar).toContain("t('redesign.nav.collapseSidebar', '收起侧边栏')");
    expect(sidebar).toContain('aria-expanded={!collapsed}');
    expect(sidebar).toContain('aria-controls="desktop-sidebar"');
    expect(sidebar).toContain('<PanelLeftClose className="w-3.5 h-3.5" />');
    expect(sidebar).toContain('<PanelLeftOpen className="w-3.5 h-3.5" />');
  });

  it('asks the navigation indicator to visit entries in their rendered order', () => {
    expect(sidebar).toMatch(
      /<SelectionIndicator\s+containerRef={asideRef}\s+activeKey={currentPage}\s+variant="nav"\s+traverseOrdered\s+\/>/s,
    );
  });

  it('renders collapsed items through one shared 32px rail grid', () => {
    expect(sidebar).toContain("const RAIL_ITEM = 'h-8 justify-center px-0';");
    expect(sidebar).toContain("const RAIL_ICON = 'w-[18px] h-[18px] shrink-0';");
    expect(sidebar).toContain('title={collapsed ? label : undefined}');
    expect(sidebar).toContain(
      "<span className={collapsed ? 'sr-only' : 'flex-1 min-w-0 truncate'}>{label}</span>",
    );
    expect(sidebar).toContain(
      "<NavGroupHeading label={t('redesign.nav.planning', '规划')} collapsed={collapsed} />",
    );
    expect(sidebar).toContain(
      'className="absolute right-1 top-1 w-1.5 h-1.5 rounded-full bg-accent task-running-indicator"',
    );
    // The pinned 自动流 entry used to be h-9 in the rail, 4px taller than every other row.
    expect(sidebar).toContain('collapsed ? `relative ${RAIL_ITEM}` : \'h-9 gap-2 px-2\'');
    expect(sidebar).toContain("collapsed ? RAIL_ITEM : 'h-8 gap-2 px-2'");
    // 16px gear and 17px album glyph were the other two rail sizes.
    expect(sidebar).toContain("collapsed ? RAIL_ICON : 'w-4 h-4 shrink-0'");
    expect(sidebar).toContain("collapsed ? RAIL_ICON : 'w-[17px] h-[17px] shrink-0'");
    expect(sidebar).not.toContain("'h-9 justify-center px-0'");
    expect(sidebar).not.toContain("'w-4 h-4 shrink-0 justify-center");
  });

  it('turns collapsed group headings into a centered hairline instead of removing them', () => {
    expect(sidebar).toContain('function NavGroupHeading({ label, collapsed }');
    expect(sidebar).toContain('<div className="h-5 flex items-center justify-center" aria-hidden="true">');
    expect(sidebar).toContain('<span className="mp-nav-group-rule" />');
    expect(sidebar).not.toContain('{!collapsed && (');
    expect(css).toMatch(
      /\.mp-nav-group-rule\s*\{[^}]*width:\s*20px;[^}]*height:\s*1px;[^}]*background:\s*var\(--color-border-strong\);/s,
    );
  });

  it('matches the sidebar chrome surface for the collapse handle', () => {
    expect(css).toMatch(
      /\.mp-sidebar-toggle\s*\{[^}]*border:\s*1px\s+solid\s+var\(--color-border-chrome\);[^}]*background:\s*var\(--mxu-bg-chrome,\s*var\(--color-bg-chrome\)\);/s,
    );
    expect(css).not.toMatch(/\.mp-sidebar-toggle\s*\{[^}]*background:\s*var\(--mp-btn-bg\);/s);
  });

  it('keeps StatusBar trigger behavior while showing only the state dot when collapsed', () => {
    expect(statusBar).toMatch(
      /'w-\[var\(--mp-sidebar-collapsed-width\)\] justify-center px-0'\s*:\s*'w-\[var\(--mp-sidebar-width\)\] justify-start px-3'/,
    );
    expect(statusBar).toContain('id="connection-panel"');
    expect(statusBar).toContain('data-connect-trigger="true"');
    expect(statusBar).toContain('onClick={(e) => toggleConnectPopover(e.currentTarget)}');
    expect(statusBar).toContain('connectionPill.className');
    expect(statusBar).toContain('connectionPill.dotClassName');
    expect(statusBar).toContain("sidebarCollapsed && '!w-6 !px-0 !gap-0 justify-center'");
    expect(statusBar).toContain(
      '{!sidebarCollapsed && <span className="truncate">{connectionPill.label}</span>}',
    );
    expect(statusBar).toContain('aria-label={sidebarCollapsed ? connectionPill.label : undefined}');
  });

  it('keeps the daily-reset readout on the narrow status bar now that the drawer is gone', () => {
    // The removed mobile drawer was the only <768px readout; assert the narrow status bar carries it.
    const mobileBranch = statusBar.slice(
      statusBar.indexOf('if (isMobile) {'),
      statusBar.indexOf('return (\n    <footer className="h-8'),
    );
    expect(mobileBranch).toContain("t('redesign.status.dailyReset', { time: resetCountdown })");
  });

  it('repositions the open connection popover when the sidebar width changes', () => {
    expect(connectPopover).toMatch(/connectAnchorRef,[\s\S]*sidebarCollapsed,/);
    expect(connectPopover).toMatch(/setConnectionSlotEl,\s*sidebarCollapsed,\s*\]\);/);
  });

  it('drops the hamburger label from every shipped dictionary', () => {
    for (const locale of LOCALE_FILES) {
      const source = readFileSync(
        new URL(`../src/i18n/locales/${locale}.ts`, import.meta.url),
        'utf8',
      );
      expect(source, locale).not.toContain('openMenu');
    }
  });
});
