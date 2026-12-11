import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { Settings } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { GAME_ICONS } from '@/assets/gameIcons';
import { useAppStore } from '@/stores/appStore';
import type { PageView } from '@/stores/types';
import { isTauri } from '@/utils/paths';
import { useShell } from './ShellContext';

interface SidebarNavItem {
  page: PageView;
  labelKey: string;
  fallback: string;
  iconSrc: string;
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
  { page: 'statistics', labelKey: 'statistics.title', fallback: '统计', iconSrc: GAME_ICONS.cards },
];

export function DesktopSidebar() {
  const { t } = useTranslation();
  const { navigateRootPage } = useShell();
  const tauriRuntime = isTauri();

  const { currentPage, instances } = useAppStore(
    useShallow((state) => ({
      currentPage: state.currentPage,
      instances: state.instances,
    })),
  );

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
    return (
      <button
        key={item.page}
        type="button"
        onClick={() => navigateRootPage(item.page)}
        aria-current={active ? 'page' : undefined}
        className={clsx(
          'w-full h-8 px-2 rounded-[8px] flex items-center gap-2 text-[13px] transition-colors select-none text-left focus-visible:outline-2 focus-visible:outline-accent',
          active
            ? 'bg-[var(--mp-selected-bg)] text-accent font-semibold'
            : 'text-text-secondary hover:bg-bg-hover hover:text-text-primary font-medium',
        )}
      >
        <img
          src={item.iconSrc}
          alt=""
          aria-hidden="true"
          className="w-[18px] h-[18px] shrink-0 object-contain select-none"
        />
        <span className="flex-1 min-w-0 truncate">{t(item.labelKey, item.fallback)}</span>
      </button>
    );
  };

  return (
    <aside
      aria-label={t('redesign.nav.sidebarLabel', 'Navigation')}
      className="w-[var(--mp-sidebar-width)] shrink-0 bg-bg-chrome border-r border-border-chrome flex flex-col min-h-0 select-none"
    >
      {/* Top pinned flow entry + 3 semantic groups (Chapter 8 Option B 180px static sidebar) */}
      <nav className="flex-1 min-h-0 overflow-y-auto p-3 flex flex-col gap-4">
        {/* Pinned primary entry: 自动流 */}
        <div>
          <button
            id="sidebar-autoflow-entry"
            type="button"
            onClick={() => navigateRootPage('main')}
            aria-current={currentPage === 'main' ? 'page' : undefined}
            className={clsx(
              'w-full h-9 px-2 rounded-[8px] flex items-center gap-2 text-[14px] transition-colors text-left focus-visible:outline-2 focus-visible:outline-accent',
              currentPage === 'main'
                ? 'bg-[var(--mp-selected-bg)] text-accent font-semibold'
                : 'text-text-secondary hover:bg-bg-hover hover:text-text-primary font-medium',
            )}
          >
            <img
              src={GAME_ICONS.footprint}
              alt=""
              aria-hidden="true"
              className="w-[18px] h-[18px] shrink-0 object-contain select-none"
            />
            <span className="flex-1 min-w-0 truncate">
              {t('redesign.nav.instances', '自动流')}
            </span>
            {runningCount > 0 && (
              <span
                className="inline-flex items-center gap-1 px-1.5 h-5 rounded-full bg-[var(--mp-accent-soft)] border border-[var(--mp-selected-border)] text-accent text-[12px] font-semibold tabular-nums shrink-0"
                title={t('redesign.nav.running')}
              >
                <span className="w-1.5 h-1.5 rounded-full bg-accent task-running-indicator" />
                <span>{runningCount > 1 ? runningCount : t('redesign.nav.running', '运行中')}</span>
              </span>
            )}
          </button>
        </div>

        {/* Group 1: 规划 */}
        <div className="space-y-1">
          <div className="px-2 h-5 flex items-center text-[12px] font-semibold text-text-muted tracking-[0.01em]">
            {t('redesign.nav.planning', '规划')}
          </div>
          <div className="space-y-1">{PLANNING_ITEMS.map(renderNavItem)}</div>
        </div>

        {/* Group 2: 图鉴 */}
        <div className="space-y-1">
          <div className="px-2 h-5 flex items-center text-[12px] font-semibold text-text-muted tracking-[0.01em]">
            {t('handbook.menu', '图鉴')}
          </div>
          <div className="space-y-1">{HANDBOOK_ITEMS.map(renderNavItem)}</div>
        </div>

        {/* Group 3: 社区与工具 */}
        <div className="space-y-1">
          <div className="px-2 h-5 flex items-center text-[12px] font-semibold text-text-muted tracking-[0.01em]">
            {t('redesign.nav.communityAndTools', '社区与工具')}
          </div>
          <div className="space-y-1">{visibleTools.map(renderNavItem)}</div>
        </div>
      </nav>

      {/* Bottom 40px flush footer: 设置 (aligned with bottom 40px Logs bar; monochrome gear only) */}
      <div className="h-10 shrink-0 border-t border-border-chrome px-3 flex items-center">
        <button
          type="button"
          onClick={() => navigateRootPage('settings')}
          aria-current={currentPage === 'settings' ? 'page' : undefined}
          className={clsx(
            'w-full h-8 px-2 rounded-[8px] flex items-center gap-2 text-[13px] transition-colors text-left focus-visible:outline-2 focus-visible:outline-accent',
            currentPage === 'settings'
              ? 'bg-[var(--mp-selected-bg)] text-accent font-semibold'
              : 'text-text-secondary hover:bg-bg-hover hover:text-text-primary font-medium',
          )}
        >
          <Settings
            className={clsx(
              'w-4 h-4 shrink-0',
              currentPage === 'settings' ? 'text-accent' : 'text-text-muted',
            )}
            strokeWidth={1.75}
          />
          <span className="flex-1 min-w-0 truncate">{t('settings.title', '设置')}</span>
        </button>
      </div>
    </aside>
  );
}
