import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import {
  BarChart3,
  Bug,
  ChefHat,
  Compass,
  Flower2,
  Layers,
  Settings,
  Sparkles,
  Sprout,
  Store,
  Users,
  type LucideIcon,
} from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useAppStore } from '@/stores/appStore';
import type { PageView } from '@/stores/types';
import { isTauri } from '@/utils/paths';
import { useShell } from './ShellContext';

interface SidebarNavItem {
  page: PageView;
  labelKey: string;
  fallback: string;
  icon: LucideIcon;
  desktopOnly?: boolean;
}

const PLANNING_ITEMS: SidebarNavItem[] = [
  { page: 'crop', labelKey: 'quickAssist.cropTileTitle', fallback: '作物与堆肥', icon: Sprout },
  { page: 'flower', labelKey: 'quickAssist.flowerTileTitle', fallback: '花朵杂交', icon: Flower2 },
  { page: 'cooking', labelKey: 'quickAssist.cookingTileTitle', fallback: '料理食谱', icon: ChefHat },
];

const HANDBOOK_ITEMS: SidebarNavItem[] = [
  { page: 'neighbor', labelKey: 'handbook.neighbors', fallback: '友邻手册', icon: Users },
  { page: 'creature', labelKey: 'handbook.creatures', fallback: '生物手册', icon: Bug },
  { page: 'starsea', labelKey: 'handbook.starsea', fallback: '星海探索', icon: Compass },
];

const COMMUNITY_TOOL_ITEMS: SidebarNavItem[] = [
  { page: 'aggregator', labelKey: 'aggregator.tabTitle', fallback: '聚合站', icon: Store },
  {
    page: 'assist',
    labelKey: 'residentAssist.title',
    fallback: '常驻辅助',
    icon: Sparkles,
    desktopOnly: true,
  },
  { page: 'statistics', labelKey: 'statistics.title', fallback: '统计', icon: BarChart3 },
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
    const Icon = item.icon;
    const active = currentPage === item.page;
    return (
      <button
        key={item.page}
        type="button"
        onClick={() => navigateRootPage(item.page)}
        aria-current={active ? 'page' : undefined}
        className={clsx(
          'w-full h-8 px-2.5 rounded-[8px] flex items-center gap-2.5 text-[13px] transition-colors select-none text-left focus-visible:outline-2 focus-visible:outline-accent',
          active
            ? 'bg-bg-elevated text-text-primary font-semibold shadow-[var(--mp-shadow-ctrl)]'
            : 'text-text-secondary hover:bg-bg-hover hover:text-text-primary',
        )}
      >
        <Icon
          className={clsx('w-4 h-4 shrink-0', active ? 'text-accent' : 'text-text-muted')}
          strokeWidth={1.75}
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
      {/* Top pinned flow entry + 3 semantic groups */}
      <nav className="flex-1 min-h-0 overflow-y-auto px-2.5 py-3 flex flex-col gap-4">
        {/* Pinned primary entry: 自动流 */}
        <div>
          <button
            type="button"
            onClick={() => navigateRootPage('main')}
            aria-current={currentPage === 'main' ? 'page' : undefined}
            className={clsx(
              'w-full h-9 px-2.5 rounded-[8px] flex items-center gap-2.5 text-[13.5px] transition-colors text-left focus-visible:outline-2 focus-visible:outline-accent',
              currentPage === 'main'
                ? 'bg-bg-elevated text-text-primary font-semibold shadow-[var(--mp-shadow-ctrl)]'
                : 'text-text-secondary hover:bg-bg-hover hover:text-text-primary',
            )}
          >
            <Layers
              className={clsx(
                'w-4 h-4 shrink-0',
                currentPage === 'main' ? 'text-accent' : 'text-text-muted',
              )}
              strokeWidth={1.75}
            />
            <span className="flex-1 min-w-0 truncate">
              {t('redesign.nav.instances', '自动流')}
            </span>
            {runningCount > 0 && (
              <span
                className="inline-flex items-center gap-1 px-1.5 h-5 rounded-full bg-[var(--mp-accent-soft)] text-accent text-[12px] font-medium tabular-nums shrink-0"
                title={t('redesign.nav.running')}
              >
                <span className="w-1.5 h-1.5 rounded-full bg-accent task-running-indicator" />
                {runningCount}
              </span>
            )}
          </button>
        </div>

        {/* Group 1: 规划 */}
        <div className="space-y-1">
          <div className="px-2.5 text-[12px] font-medium text-text-muted tracking-wide">
            {t('redesign.nav.planning', '规划')}
          </div>
          <div className="space-y-0.5">{PLANNING_ITEMS.map(renderNavItem)}</div>
        </div>

        {/* Group 2: 图鉴 */}
        <div className="space-y-1">
          <div className="px-2.5 text-[12px] font-medium text-text-muted tracking-wide">
            {t('handbook.menu', '图鉴')}
          </div>
          <div className="space-y-0.5">{HANDBOOK_ITEMS.map(renderNavItem)}</div>
        </div>

        {/* Group 3: 社区与工具 */}
        <div className="space-y-1">
          <div className="px-2.5 text-[12px] font-medium text-text-muted tracking-wide">
            {t('redesign.nav.communityAndTools', '社区与工具')}
          </div>
          <div className="space-y-0.5">{visibleTools.map(renderNavItem)}</div>
        </div>
      </nav>

      {/* Bottom 40px flush footer: 设置 (aligned with bottom 40px Logs bar) */}
      <div className="h-10 shrink-0 border-t border-border-chrome px-2.5 flex items-center">
        <button
          type="button"
          onClick={() => navigateRootPage('settings')}
          aria-current={currentPage === 'settings' ? 'page' : undefined}
          className={clsx(
            'w-full h-8 px-2.5 rounded-[8px] flex items-center gap-2.5 text-[13px] transition-colors text-left focus-visible:outline-2 focus-visible:outline-accent',
            currentPage === 'settings'
              ? 'bg-bg-elevated text-text-primary font-semibold shadow-[var(--mp-shadow-ctrl)]'
              : 'text-text-secondary hover:bg-bg-hover hover:text-text-primary',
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
