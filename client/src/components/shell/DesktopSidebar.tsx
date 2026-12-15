import { useCallback, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import {
  Images,
  PanelLeftClose,
  PanelLeftOpen,
  Settings,
  type LucideIcon,
} from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { GAME_ICONS } from '@/assets/gameIcons';
import { useAppStore } from '@/stores/appStore';
import type { PageView } from '@/stores/types';
import { isTauri } from '@/utils/paths';
import { useModalFocusTrap } from '@/components/ui/Modal';
import { SelectionIndicator } from '@/components/ui/SelectionIndicator';
import { useShell } from './ShellContext';

interface SidebarNavItem {
  page: PageView;
  labelKey: string;
  fallback: string;
  iconSrc?: string;
  icon?: LucideIcon;
  desktopOnly?: boolean;
}

const PLANNING_ITEMS: SidebarNavItem[] = [
  { page: 'crop', labelKey: 'quickAssist.cropTileTitle', fallback: '作物与堆肥', iconSrc: GAME_ICONS.wheat },
  { page: 'flower', labelKey: 'quickAssist.flowerTileTitle', fallback: '花朵杂交', iconSrc: GAME_ICONS.flower },
  { page: 'cooking', labelKey: 'quickAssist.cookingTileTitle', fallback: '料理食谱', iconSrc: GAME_ICONS.dish },
];

const HANDBOOK_ITEMS: SidebarNavItem[] = [
  { page: 'neighbor', labelKey: 'handbook.neighbors', fallback: '友邻手册', iconSrc: GAME_ICONS.npc },
  { page: 'creature', labelKey: 'handbook.creatures', fallback: '生物手册', iconSrc: GAME_ICONS.shell },
  { page: 'starsea', labelKey: 'handbook.starsea', fallback: '星海探索', iconSrc: GAME_ICONS.starsea },
];

const COMMUNITY_TOOL_ITEMS: SidebarNavItem[] = [
  { page: 'aggregator', labelKey: 'aggregator.tabTitle', fallback: '聚合站', iconSrc: GAME_ICONS.ticket },
  {
    page: 'assist',
    labelKey: 'residentAssist.title',
    fallback: '常驻辅助',
    iconSrc: GAME_ICONS.plan,
    desktopOnly: true,
  },
  {
    page: 'album',
    labelKey: 'photoAlbum.navTitle',
    fallback: '本地相册',
    icon: Images,
    desktopOnly: true,
  },
  { page: 'statistics', labelKey: 'redesign.nav.statistics', fallback: '统计', iconSrc: GAME_ICONS.cards },
];

/**
 * Icon-rail geometry shared by every rail row: the 56px rail minus `nav.p-3` padding leaves
 * 32px of usable width, so each row is a 32x32 square and every glyph is 18px. Keeping this in
 * one place stops the next nav item from reintroducing a 34/36px row or a 16/17px icon.
 */
const RAIL_ITEM = 'h-8 justify-center px-0';
const RAIL_ICON = 'w-[18px] h-[18px] shrink-0';

/** 导航分组标题：展开时显示文字，收起为图标栏时退化为一条居中细横线，保持分组间距节奏一致。 */
function NavGroupHeading({ label, collapsed }: { label: string; collapsed: boolean }) {
  if (collapsed) {
    return (
      <div className="h-5 flex items-center justify-center" aria-hidden="true">
        <span className="mp-nav-group-rule" />
      </div>
    );
  }
  return (
    <div className="px-2 h-5 flex items-center text-[12px] font-semibold text-text-muted tracking-[0.01em]">
      {label}
    </div>
  );
}

export function DesktopSidebar() {
  const { t } = useTranslation();
  const {
    navigateRootPage,
    sidebarCollapsed,
    sidebarExpandedOverlay,
    setSidebarExpandedOverlay,
    toggleSidebarCollapsed,
    narrowNav,
  } = useShell();
  const asideRef = useRef<HTMLElement>(null);
  const tauriRuntime = isTauri();

  const { currentPage, instances } = useAppStore(
    useShallow((state) => ({
      currentPage: state.currentPage,
      instances: state.instances,
    })),
  );

  // Narrow windows keep the 56px rail docked and expand it as a floating panel, so labels are
  // visible exactly when the overlay is open there. Wide windows toggle the inline rail instead.
  const labelsVisible = narrowNav ? sidebarExpandedOverlay : !sidebarCollapsed;
  const overlayOpen = narrowNav && sidebarExpandedOverlay;
  const collapsed = !labelsVisible;

  const closeOverlay = useCallback(
    () => setSidebarExpandedOverlay(false),
    [setSidebarExpandedOverlay],
  );

  useModalFocusTrap({
    active: overlayOpen,
    containerRef: asideRef,
    onEscape: closeOverlay,
  });

  const runningCount = useMemo(
    () => instances.filter((inst) => inst.isRunning).length,
    [instances],
  );

  const visibleTools = useMemo(
    () => COMMUNITY_TOOL_ITEMS.filter((item) => !item.desktopOnly || tauriRuntime),
    [tauriRuntime],
  );

  const renderNavItem = (item: SidebarNavItem) => {
    const active = currentPage === item.page;
    const label = t(item.labelKey, item.fallback);
    return (
      <button
        key={item.page}
        type="button"
        onClick={() => navigateRootPage(item.page)}
        aria-current={active ? 'page' : undefined}
        data-selection-key={item.page}
        title={collapsed ? label : undefined}
        className={clsx(
          'w-full rounded-[8px] flex items-center text-[13px] transition-colors select-none text-left focus-visible:outline-2 focus-visible:outline-accent',
          collapsed ? RAIL_ITEM : 'h-8 gap-2 px-2',
          active
            ? 'text-accent font-semibold'
            : 'text-text-secondary hover:bg-bg-hover hover:text-text-primary font-medium',
        )}
      >
        {item.iconSrc ? (
          <img
            src={item.iconSrc}
            alt=""
            aria-hidden="true"
            className={clsx(RAIL_ICON, 'object-contain select-none')}
          />
        ) : item.icon ? (
          <item.icon
            className={clsx(
              collapsed ? RAIL_ICON : 'w-[17px] h-[17px] shrink-0',
              active ? 'text-accent' : 'text-text-muted',
            )}
            strokeWidth={1.8}
            aria-hidden="true"
          />
        ) : null}
        <span className={collapsed ? 'sr-only' : 'flex-1 min-w-0 truncate'}>{label}</span>
      </button>
    );
  };

  const sidebarBody = () => (
    <>
      <nav className="relative z-[1] flex-1 min-h-0 overflow-y-auto p-3 flex flex-col gap-4">
        {/* Pinned primary entry: 自动流 */}
        <div>
          <button
            id="sidebar-autoflow-entry"
            type="button"
            onClick={() => navigateRootPage('main')}
            aria-current={currentPage === 'main' ? 'page' : undefined}
            data-selection-key="main"
            title={collapsed ? t('redesign.nav.instances', '自动流') : undefined}
            className={clsx(
              'w-full rounded-[8px] flex items-center text-[14px] transition-colors text-left focus-visible:outline-2 focus-visible:outline-accent',
              // The rail uses the shared 32px square so this row lines up with the groups below.
              collapsed ? `relative ${RAIL_ITEM}` : 'h-9 gap-2 px-2',
              currentPage === 'main'
                ? 'text-accent font-semibold'
                : 'text-text-secondary hover:bg-bg-hover hover:text-text-primary font-medium',
            )}
          >
            <img
              src={GAME_ICONS.footprint}
              alt=""
              aria-hidden="true"
              className={clsx(RAIL_ICON, 'object-contain select-none')}
            />
            <span className={collapsed ? 'sr-only' : 'flex-1 min-w-0 truncate'}>
              {t('redesign.nav.instances', '自动流')}
            </span>
            {runningCount > 0 &&
              (collapsed ? (
                <>
                  <span
                    className="absolute right-1 top-1 w-1.5 h-1.5 rounded-full bg-accent task-running-indicator"
                    aria-hidden="true"
                  />
                  <span className="sr-only">{t('redesign.nav.running', '运行中')}</span>
                </>
              ) : (
                <span
                  className="inline-flex items-center gap-1 px-1.5 h-5 rounded-full bg-[var(--mp-accent-soft)] border border-[var(--mp-selected-border)] text-accent text-[12px] font-semibold tabular-nums shrink-0"
                  title={t('redesign.nav.running')}
                >
                  <span className="w-1.5 h-1.5 rounded-full bg-accent task-running-indicator" />
                  <span>{runningCount > 1 ? runningCount : t('redesign.nav.running', '运行中')}</span>
                </span>
              ))}
          </button>
        </div>

        {/* Group 1: 规划 */}
        <div className="space-y-1">
          <NavGroupHeading label={t('redesign.nav.planning', '规划')} collapsed={collapsed} />
          <div className="space-y-1">{PLANNING_ITEMS.map(renderNavItem)}</div>
        </div>

        {/* Group 2: 图鉴 */}
        <div className="space-y-1">
          <NavGroupHeading label={t('handbook.menu', '图鉴')} collapsed={collapsed} />
          <div className="space-y-1">{HANDBOOK_ITEMS.map(renderNavItem)}</div>
        </div>

        {/* Group 3: 社区与工具 */}
        <div className="space-y-1">
          <NavGroupHeading
            label={t('redesign.nav.communityAndTools', '社区与工具')}
            collapsed={collapsed}
          />
          <div className="space-y-1">{visibleTools.map(renderNavItem)}</div>
        </div>
      </nav>

      {/* Bottom 40px flush footer: 设置 (aligned with bottom 40px Logs bar; monochrome gear only) */}
      <div className="relative z-[1] h-10 shrink-0 border-t border-border-chrome px-3 flex items-center">
        <button
          type="button"
          onClick={() => navigateRootPage('settings')}
          aria-current={currentPage === 'settings' ? 'page' : undefined}
          data-selection-key="settings"
          title={collapsed ? t('settings.title', '设置') : undefined}
          className={clsx(
            'w-full rounded-[8px] flex items-center text-[13px] transition-colors text-left focus-visible:outline-2 focus-visible:outline-accent',
            collapsed ? RAIL_ITEM : 'h-8 gap-2 px-2',
            currentPage === 'settings'
              ? 'text-accent font-semibold'
              : 'text-text-secondary hover:bg-bg-hover hover:text-text-primary font-medium',
          )}
        >
          <Settings
            className={clsx(
              collapsed ? RAIL_ICON : 'w-4 h-4 shrink-0',
              currentPage === 'settings' ? 'text-accent' : 'text-text-muted',
            )}
            strokeWidth={1.75}
          />
          <span className={collapsed ? 'sr-only' : 'flex-1 min-w-0 truncate'}>
            {t('settings.title', '设置')}
          </span>
        </button>
      </div>
    </>
  );

  return (
    <aside
      id="desktop-sidebar"
      ref={asideRef}
      data-collapsed={collapsed ? 'true' : 'false'}
      data-narrow={narrowNav ? 'true' : 'false'}
      data-overlay={overlayOpen ? 'true' : 'false'}
      // The narrow overlay behaves as a modal panel (focus trap + dimmed backdrop), so it keeps the
      // dialog semantics the removed mobile drawer used to declare.
      role={overlayOpen ? 'dialog' : undefined}
      aria-modal={overlayOpen ? true : undefined}
      aria-label={t('redesign.nav.sidebarLabel', 'Navigation')}
      className={clsx(
        'relative shrink-0 bg-bg-chrome flex flex-col min-h-0 select-none',
        // The floating panel paints its own seam, so the rail's border would otherwise show as a
        // stray vertical line inside the expanded panel (visible through translucent wallpapers).
        overlayOpen ? 'z-30 border-r border-transparent' : 'border-r border-border-chrome',
        sidebarCollapsed
          ? 'w-[var(--mp-sidebar-collapsed-width)]'
          : 'w-[var(--mp-sidebar-width)]',
      )}
    >
      {overlayOpen && (
        <div
          aria-hidden="true"
          onClick={closeOverlay}
          className="fixed inset-0 z-0 bg-black/25"
        />
      )}

      <div
        className={clsx(
          'flex flex-col min-h-0',
          // Overlay mode keeps the 56px docked rail as the layout box, so the expanded panel floats
          // above the main column instead of pushing it aside.
          overlayOpen
            ? 'absolute inset-y-0 left-0 z-10 w-[var(--mp-sidebar-width)] bg-bg-chrome border-r border-border-chrome shadow-[var(--mp-shadow-popover)]'
            : 'flex-1 w-full',
        )}
      >
        <SelectionIndicator containerRef={asideRef} activeKey={currentPage} variant="nav" />
        {sidebarBody()}
      </div>

      <div className="mp-sidebar-toggle-zone">
        <button
          type="button"
          onClick={toggleSidebarCollapsed}
          aria-label={
            labelsVisible
              ? t('redesign.nav.collapseSidebar', '收起侧边栏')
              : t('redesign.nav.expandSidebar', '展开侧边栏')
          }
          aria-expanded={labelsVisible}
          aria-controls="desktop-sidebar"
          title={
            labelsVisible
              ? t('redesign.nav.collapseSidebar', '收起侧边栏')
              : t('redesign.nav.expandSidebar', '展开侧边栏')
          }
          data-testid="sidebar-collapse-toggle"
          className="mp-sidebar-toggle"
        >
          {labelsVisible ? (
            <PanelLeftClose className="w-3.5 h-3.5" />
          ) : (
            <PanelLeftOpen className="w-3.5 h-3.5" />
          )}
        </button>
      </div>
    </aside>
  );
}
