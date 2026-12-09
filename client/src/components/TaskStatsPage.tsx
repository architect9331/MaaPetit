import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import clsx from 'clsx';
import { toast } from 'sonner';
import {
  ArrowLeft,
  Award,
  BarChart3,
  CalendarDays,
  CalendarHeart,
  ChevronLeft,
  ChevronRight,
  Clock,
  Download,
  Fish,
  MoreHorizontal,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { useAppStore } from '@/stores/appStore';
import { petitServerDayKey } from '@/stores/accountStateStore';
import { useExplorationStore } from '@/services/explorationService';
import { apiGet, apiPost } from '@/utils/backendApi';
import { isTauri } from '@/utils/paths';
import {
  calcCatchesPerHour,
  clampDayToMonth,
  FishingReportPanel,
  FishRarityBadge,
  formatDateTime,
  formatDuration,
  formatMonthLabel,
  MODE_META,
  RadiantBadge,
  shiftMonth,
  type FishingMode,
  type FishingStatsResponse,
} from './FishingReportPanel';
import { ConfirmDialog } from './ConfirmDialog';
import {
  countFishMapByRarity,
  FISH_RARITY_META,
  getFishRarity,
  raritySortRank,
  type FishRarity,
} from '@/utils/fishRarity';
import { Segmented } from './ui/FeaturePage';
import { ItemIcon } from './ui/ItemIcon';

const MODE_ORDER: readonly FishingMode[] = ['coastal', 'bazaar_bridge', 'spot', 'assist'];
type SpeciesRarityFilter = 'all' | 'rare' | 'gold' | 'purple' | 'radiant';

function companionDays(firstIso?: string | null, activeDaysCount = 0): number {
  if (!firstIso) return activeDaysCount;
  const start = new Date(firstIso);
  if (Number.isNaN(start.getTime())) return activeDaysCount;
  const diffDays = Math.floor((Date.now() - start.getTime()) / (24 * 3600 * 1000)) + 1;
  return Math.max(1, activeDaysCount, diffDays);
}

export function TaskStatsPage({ onClose }: { onClose: () => void }) {
  const anyTaskRunning = useAppStore((state) => state.instances.some((inst) => inst.isRunning));
  const assistRunning = useExplorationStore((state) => state.enabled && state.status === 'running');
  const liveActive = anyTaskRunning || assistRunning;

  const todayKey = petitServerDayKey();
  const [activeTab, setActiveTab] = useState<'daily' | 'overview'>('daily');
  const [data, setData] = useState<FishingStatsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [clearing, setClearing] = useState(false);
  const [error, setError] = useState('');
  const [speciesQuery, setSpeciesQuery] = useState('');
  const [speciesSort, setSpeciesSort] = useState<'count' | 'rarity' | 'recent'>('count');
  const [speciesRarityFilter, setSpeciesRarityFilter] = useState<SpeciesRarityFilter>('all');
  const [monthKey, setMonthKey] = useState<string>(() => todayKey.slice(0, 7));
  const [selectedDay, setSelectedDay] = useState<string>(todayKey);
  const [showCalendar, setShowCalendar] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [clearConfirmOpen, setClearConfirmOpen] = useState(false);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = 0;
    }
  }, [activeTab]);

  useEffect(() => {
    if (!moreMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setMoreMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMoreMenuOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [moreMenuOpen]);

  const loadStats = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = isTauri()
        ? await invoke<FishingStatsResponse>('get_fishing_stats', { accountKey: null })
        : await apiGet<FishingStatsResponse>('/fishing-stats');
      setData(res);
      setError('');
    } catch (err) {
      setError(String(err));
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  const handleClear = useCallback(async () => {
    setClearing(true);
    try {
      const res = isTauri()
        ? await invoke<FishingStatsResponse>('clear_fishing_stats', { accountKey: null })
        : await apiPost<FishingStatsResponse>('/fishing-stats/clear', {});
      setData(res);
      setError('');
      toast.success('已清空本地钓鱼统计');
    } catch (err) {
      toast.error(`清空失败：${String(err)}`);
    } finally {
      setClearing(false);
    }
  }, []);

  useEffect(() => {
    void loadStats();
    if (!isTauri()) return;
    let dispose: (() => void) | undefined;
    void listen('fishing-stats-changed', () => {
      void loadStats(true);
    }).then((fn) => {
      dispose = fn;
    });
    return () => dispose?.();
  }, [loadStats]);

  // 钓鱼任务或常驻辅助运行中时每 5 秒轻量刷新一次，实时展示最新渔获
  useEffect(() => {
    if (!liveActive) return;
    const timer = window.setInterval(() => {
      void loadStats(true);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [liveActive, loadStats]);

  const totals = data?.stats?.totals;
  const totalCatches = totals?.total_catches ?? 0;
  const totalCasts = totals?.total_casts ?? 0;
  const totalGold = totals?.total_gold_catches ?? 0;
  const totalRadiant = totals?.total_radiant_catches ?? 0;
  const totalNew = totals?.total_new_catches ?? 0;
  const totalDuration = totals?.total_duration_secs ?? 0;
  const totalSessions = totals?.total_sessions ?? 0;
  const activeDays = totals?.active_days ?? 0;
  const bestCph = totals?.best_catches_per_hour ?? 0;
  const avgCph = calcCatchesPerHour(totalCatches, totalDuration);
  const catchRate = totalCasts > 0 ? Math.round((totalCatches / totalCasts) * 100) : 0;
  const goldRate = totalCatches > 0 ? Math.round((totalGold / totalCatches) * 100) : 0;
  const daysWithUser = companionDays(totals?.first_recorded_at, activeDays);

  const allSpeciesRows = useMemo(() => {
    return Object.entries(totals?.fish ?? {}).map(([name, info]) => ({
      name,
      count: info.count ?? 0,
      radiantCount: info.radiant_count ?? 0,
      lastCaughtAt: info.last_caught_at ?? null,
      rarity: getFishRarity(name, info.rarity) as FishRarity,
    }));
  }, [totals?.fish]);

  const raritySummary = useMemo(() => {
    let goldCount = 0;
    let purpleCount = 0;
    let goldSpecies = 0;
    let purpleSpecies = 0;
    for (const item of allSpeciesRows) {
      if (item.rarity === 'gold') {
        goldCount += item.count;
        goldSpecies += 1;
      } else if (item.rarity === 'purple') {
        purpleCount += item.count;
        purpleSpecies += 1;
      }
    }
    return {
      goldCount: Math.max(goldCount, totals?.total_gold_rarity_catches ?? 0),
      purpleCount: Math.max(purpleCount, totals?.total_purple_catches ?? 0),
      goldSpecies,
      purpleSpecies,
    };
  }, [allSpeciesRows, totals?.total_gold_rarity_catches, totals?.total_purple_catches]);

  const speciesRows = useMemo(() => {
    const query = speciesQuery.trim().toLowerCase();
    const filtered = allSpeciesRows.filter((item) => {
      if (speciesRarityFilter === 'rare' && item.rarity === 'normal') return false;
      if (speciesRarityFilter === 'gold' && item.rarity !== 'gold') return false;
      if (speciesRarityFilter === 'purple' && item.rarity !== 'purple') return false;
      if (speciesRarityFilter === 'radiant' && item.radiantCount <= 0) return false;
      if (query && !item.name.toLowerCase().includes(query)) return false;
      return true;
    });
    return filtered.sort((a, b) => {
      if (speciesSort === 'rarity') {
        const ra = raritySortRank(a.rarity);
        const rb = raritySortRank(b.rarity);
        if (ra !== rb) return ra - rb;
      } else if (speciesSort === 'recent') {
        const ta = a.lastCaughtAt ?? '';
        const tb = b.lastCaughtAt ?? '';
        if (tb !== ta) return tb.localeCompare(ta);
      }
      return b.count - a.count || a.name.localeCompare(b.name, 'zh-CN');
    });
  }, [allSpeciesRows, speciesQuery, speciesRarityFilter, speciesSort]);

  const maxSpeciesCount = useMemo(
    () => speciesRows.reduce((maxVal, item) => Math.max(maxVal, item.count), 1),
    [speciesRows],
  );

  const namedTotal = useMemo(
    () => Object.values(totals?.fish ?? {}).reduce((sum, item) => sum + (item.count ?? 0), 0),
    [totals?.fish],
  );

  const modeRarityTotals = useMemo(() => {
    const acc: Record<string, { gold: number; purple: number }> = {};
    for (const dayDoc of Object.values(data?.stats?.days ?? {})) {
      for (const session of dayDoc.sessions ?? []) {
        const mode = String(session.mode || 'spot');
        const bucket = acc[mode] ?? { gold: 0, purple: 0 };
        const rc = countFishMapByRarity(session.fish, session.fish_rarity ?? dayDoc.fish_rarity);
        bucket.gold += Math.max(rc.gold, session.gold_rarity_catches ?? 0);
        bucket.purple += Math.max(rc.purple, session.purple_catches ?? 0);
        acc[mode] = bucket;
      }
    }
    return acc;
  }, [data?.stats?.days]);

  const modeRows = useMemo(() => {
    const map = totals?.by_mode ?? {};
    return MODE_ORDER.map((mode) => {
      const rec = map[mode] ?? {
        sessions: 0,
        completed: 0,
        casts: 0,
        catches: 0,
        gold_catches: 0,
        purple_catches: 0,
        gold_rarity_catches: 0,
        new_catches: 0,
        unidentified_catches: 0,
        eats: 0,
        escaped: 0,
        timeouts: 0,
        duration_secs: 0,
        last_run_at: null,
      };
      const rareCounts = modeRarityTotals[mode] ?? { gold: 0, purple: 0 };
      return {
        mode,
        meta: MODE_META[mode],
        record: rec,
        goldQuality: Math.max(rareCounts.gold, rec.gold_rarity_catches ?? 0),
        purpleQuality: Math.max(rareCounts.purple, rec.purple_catches ?? 0),
        cph: calcCatchesPerHour(rec.catches, rec.duration_secs),
        goldRate: rec.catches > 0 ? Math.round((rec.gold_catches / rec.catches) * 100) : 0,
      };
    });
  }, [modeRarityTotals, totals?.by_mode]);

  const availableDayKeys = useMemo(
    () => Object.keys(data?.stats?.days ?? {}).sort(),
    [data?.stats?.days],
  );
  const latestRecordedDay = availableDayKeys[availableDayKeys.length - 1];
  const isEmpty =
    !loading &&
    !error &&
    totalCatches === 0 &&
    totalSessions === 0 &&
    availableDayKeys.length === 0;

  const handleExportJson = () => {
    if (!data?.stats) return;
    const blob = new Blob([JSON.stringify(data.stats, null, 2)], {
      type: 'application/json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `maapetit-fishing-stats-${todayKey}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="flex flex-1 min-h-0 flex-col overflow-hidden bg-bg-canvas text-text-primary">
      {/* Artideck 64px Page Header with flush underline tabs + contextual controls (04a / 04b / 04c / 04d) */}
      <header className="mp-page-header">
        <div className="mp-page-header-left">
          <button
            type="button"
            onClick={onClose}
            aria-label="返回主界面"
            className="rounded-lg p-1.5 hover:bg-bg-hover md:hidden"
          >
            <ArrowLeft className="h-5 w-5 text-text-secondary" />
          </button>
          <BarChart3 className="h-5 w-5 text-accent md:hidden" />
          <h1 className="mp-page-title">统计</h1>
          <nav className="mp-tabs" role="tablist" aria-label="统计视图">
            {(
              [
                ['daily', '渔获日报'],
                ['overview', '累计总览'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={activeTab === key}
                onClick={() => setActiveTab(key)}
                className={clsx('mp-tab', activeTab === key && 'active')}
              >
                {label}
              </button>
            ))}
          </nav>
          {liveActive && (
            <span className="hidden xl:inline-flex items-center gap-1.5 rounded-full bg-[var(--mp-accent-soft)] px-2.5 py-0.5 text-[11px] font-medium text-accent shrink-0">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent" />
              实时同步中
            </span>
          )}
        </div>

        <div className="mp-page-header-right">
          {!isEmpty && activeTab === 'daily' && (
            <>
              <div className="inline-flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => {
                    const nextMonth = shiftMonth(monthKey, -1);
                    setMonthKey(nextMonth);
                    setSelectedDay((prev) => clampDayToMonth(nextMonth, prev));
                  }}
                  aria-label="上个月"
                  className="mp-icon-btn"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setShowCalendar((v) => !v)}
                  aria-pressed={showCalendar}
                  title="展开或收起月历"
                  className={clsx(
                    'mp-btn mp-btn-sm tabular-nums',
                    showCalendar && '!border-accent !bg-[var(--mp-accent-soft)] !text-accent',
                  )}
                >
                  <span>{formatMonthLabel(monthKey)}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const nextMonth = shiftMonth(monthKey, 1);
                    setMonthKey(nextMonth);
                    setSelectedDay((prev) => clampDayToMonth(nextMonth, prev));
                  }}
                  aria-label="下个月"
                  className="mp-icon-btn"
                >
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
              <button
                type="button"
                onClick={handleExportJson}
                disabled={!availableDayKeys.length}
                title="导出本地钓鱼统计 JSON"
                className="mp-btn mp-btn-sm"
              >
                <Download className="h-3.5 w-3.5 lg:hidden" />
                <span className="hidden sm:inline">导出 JSON</span>
              </button>
            </>
          )}

          {!isEmpty && activeTab === 'overview' && (
            <>
              <div className="mp-segmented hidden md:inline-flex">
                {(
                  [
                    ['all', '全部'],
                    ['rare', '紫·金'],
                    ['gold', '金色'],
                    ['purple', '紫色'],
                    ['radiant', '焕彩'],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setSpeciesRarityFilter(id)}
                    className={clsx('mp-seg-item', speciesRarityFilter === id && 'active')}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={handleExportJson}
                disabled={!availableDayKeys.length}
                title="导出本地钓鱼统计 JSON"
                className="mp-btn mp-btn-sm"
              >
                <Download className="h-3.5 w-3.5 xl:hidden" />
                <span className="hidden xl:inline">导出 JSON</span>
              </button>
            </>
          )}

          <div ref={moreMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setMoreMenuOpen((v) => !v)}
              aria-label="更多操作"
              aria-expanded={moreMenuOpen}
              className="mp-icon-btn"
            >
              <MoreHorizontal className="h-4 w-4" />
            </button>
            {moreMenuOpen && (
              <div className="absolute right-0 top-[calc(100%+6px)] z-50 w-44 rounded-[10px] border border-border-strong bg-bg-elevated p-1 shadow-[var(--mp-shadow-popover)]">
                {activeTab === 'daily' && !isEmpty && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setMonthKey(todayKey.slice(0, 7));
                        setSelectedDay(todayKey);
                        setMoreMenuOpen(false);
                      }}
                      className="w-full flex items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-left text-[12.5px] text-text-primary hover:bg-bg-hover"
                    >
                      <CalendarDays className="h-3.5 w-3.5 text-text-muted" />
                      <span>跳到今天</span>
                    </button>
                    {latestRecordedDay && latestRecordedDay !== selectedDay && (
                      <button
                        type="button"
                        onClick={() => {
                          setMonthKey(latestRecordedDay.slice(0, 7));
                          setSelectedDay(latestRecordedDay);
                          setMoreMenuOpen(false);
                        }}
                        className="w-full flex items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-left text-[12.5px] text-text-primary hover:bg-bg-hover"
                      >
                        <Clock className="h-3.5 w-3.5 text-text-muted" />
                        <span>最近记录 ({latestRecordedDay.slice(5)})</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setShowCalendar((v) => !v);
                        setMoreMenuOpen(false);
                      }}
                      className="w-full flex items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-left text-[12.5px] text-text-primary hover:bg-bg-hover"
                    >
                      <CalendarDays className="h-3.5 w-3.5 text-text-muted" />
                      <span>{showCalendar ? '收起月历' : '展开月历'}</span>
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    void loadStats();
                  }}
                  className="w-full flex items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-left text-[12.5px] text-text-primary hover:bg-bg-hover"
                >
                  <RefreshCw className={clsx('h-3.5 w-3.5 text-text-muted', loading && 'animate-spin')} />
                  <span>刷新统计</span>
                </button>
                {!isEmpty && (
                  <>
                    <div className="my-1 border-t border-border" />
                    <button
                      type="button"
                      disabled={clearing}
                      onClick={() => {
                        setMoreMenuOpen(false);
                        setClearConfirmOpen(true);
                      }}
                      className="w-full flex items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-left text-[12.5px] text-error hover:bg-error/10 disabled:opacity-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>清空本地统计</span>
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      </header>

      {/* 主滚动区域（Artideck 04a / 04b / 04c / 04d 平面无外框卡片结构） */}
      <div ref={scrollContainerRef} className="flex-1 overflow-y-auto px-5 py-5 lg:px-8 lg:py-6 flex flex-col">
        {isEmpty ? (
          /* Artideck 04c 空态页 */
          <div className="flex-1 flex flex-col items-center justify-center text-center py-12 px-4">
            <div className="w-12 h-12 rounded-[12px] border border-border bg-bg-panel flex items-center justify-center text-text-muted mb-4">
              <BarChart3 className="h-5 w-5" />
            </div>
            <h2 className="text-[16px] font-semibold text-text-primary">还没有钓鱼记录</h2>
            <p className="mt-1.5 max-w-[340px] text-[13px] leading-5 text-text-muted">
              运行一次自动钓鱼任务后，每日渔获曲线、品质分布与耗时会自动汇集在这里。
            </p>
            <button
              type="button"
              onClick={onClose}
              className="mp-btn mp-btn-primary mt-5"
            >
              去开始任务
            </button>
          </div>
        ) : activeTab === 'daily' ? (
          <div className="max-w-[1080px] w-full">
            <FishingReportPanel
              data={data}
              loading={loading}
              error={error}
              onRefresh={() => void loadStats()}
              onClear={handleClear}
              clearing={clearing}
              monthKey={monthKey}
              onMonthKeyChange={setMonthKey}
              selectedDay={selectedDay}
              onSelectedDayChange={setSelectedDay}
              showCalendar={showCalendar}
              onShowCalendarChange={setShowCalendar}
              hideTopBar
            />
          </div>
        ) : (
          <div className="max-w-[1080px] w-full space-y-6">
            {/* 窄屏/移动端品质筛选第二行，避免挤压顶栏页签 */}
            <div className="md:hidden flex items-center gap-2 overflow-x-auto pb-1">
              <div className="mp-segmented shrink-0">
                {(
                  [
                    ['all', '全部'],
                    ['rare', '紫·金'],
                    ['gold', '金色'],
                    ['purple', '紫色'],
                    ['radiant', '焕彩'],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setSpeciesRarityFilter(id)}
                    className={clsx('mp-seg-item', speciesRarityFilter === id && 'active')}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {/* Artideck 04b 无框四列 KPI 栏（窄屏自动 2×2） */}
            <div className="grid grid-cols-2 gap-x-6 gap-y-4 pb-5 border-b border-border lg:grid-cols-4">
              <div>
                <div className="flex items-center gap-1.5 text-[12px] text-text-muted">
                  <Fish className="h-3.5 w-3.5 text-text-muted" />
                  <span>累计钓获总数</span>
                </div>
                <div className="mt-1.5 text-[22px] font-semibold leading-7 tabular-nums text-text-primary">
                  {totalCatches.toLocaleString('zh-CN')}{' '}
                  <span className="text-[13px] font-normal text-text-secondary">条</span>
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-x-1.5 text-[12px] text-text-muted">
                  <span className={clsx('font-medium', FISH_RARITY_META.gold.textClass)}>
                    金色 {raritySummary.goldCount.toLocaleString('zh-CN')}
                  </span>
                  <span>·</span>
                  <span className={clsx('font-medium', FISH_RARITY_META.purple.textClass)}>
                    紫色 {raritySummary.purpleCount.toLocaleString('zh-CN')}
                  </span>
                  {totalRadiant > 0 && (
                    <>
                      <span>·</span>
                      <span className="font-medium text-fuchsia-700 dark:text-fuchsia-300">
                        焕彩 {totalRadiant.toLocaleString('zh-CN')}
                      </span>
                    </>
                  )}
                  {totalGold > 0 && (
                    <>
                      <span>·</span>
                      <span>
                        金边 {totalGold.toLocaleString('zh-CN')}（{goldRate}%）
                      </span>
                    </>
                  )}
                  {totalNew > 0 && (
                    <>
                      <span>·</span>
                      <span>新图鉴 {totalNew}</span>
                    </>
                  )}
                </div>
              </div>

              <div>
                <div className="flex items-center gap-1.5 text-[12px] text-text-muted">
                  <Clock className="h-3.5 w-3.5 text-text-muted" />
                  <span>累计垂钓时长与效率</span>
                </div>
                <div className="mt-1.5 text-[22px] font-semibold leading-7 tabular-nums text-text-primary">
                  {formatDuration(totalDuration)}
                </div>
                <div className="mt-1 text-[12px] text-text-muted">
                  {avgCph > 0
                    ? `平均 ${avgCph} 条/时 · 单轮最佳 ${bestCph > 0 ? `${bestCph} 条/时` : '—'}`
                    : '累计时长随垂钓自动汇总'}
                </div>
              </div>

              <div>
                <div className="flex items-center gap-1.5 text-[12px] text-text-muted">
                  <CalendarHeart className="h-3.5 w-3.5 text-text-muted" />
                  <span>相伴与垂钓场次</span>
                </div>
                <div className="mt-1.5 text-[22px] font-semibold leading-7 tabular-nums text-text-primary">
                  {totalSessions.toLocaleString('zh-CN')}{' '}
                  <span className="text-[13px] font-normal text-text-secondary">次垂钓</span>
                </div>
                <div className="mt-1 text-[12px] text-text-muted">
                  {activeDays > 0
                    ? `已记录 ${daysWithUser} 天（活跃 ${activeDays} 天）· 收竿率 ${catchRate}%`
                    : '开始钓鱼后自动记录里程碑'}
                </div>
              </div>

              <div>
                <div className="flex items-center gap-1.5 text-[12px] text-text-muted">
                  <Award className="h-3.5 w-3.5 text-text-muted" />
                  <span>已识别鱼种收藏</span>
                </div>
                <div className="mt-1.5 text-[22px] font-semibold leading-7 tabular-nums text-text-primary">
                  {Object.keys(totals?.fish ?? {}).length}{' '}
                  <span className="text-[13px] font-normal text-text-secondary">种</span>
                </div>
                <div className="mt-1 text-[12px] text-text-muted">
                  {namedTotal > 0 ? (
                    <span className="inline-flex flex-wrap items-center gap-x-1.5">
                      <span className={clsx('font-medium', FISH_RARITY_META.gold.textClass)}>
                        金色 {raritySummary.goldSpecies} 种
                      </span>
                      <span>·</span>
                      <span className={clsx('font-medium', FISH_RARITY_META.purple.textClass)}>
                        紫色 {raritySummary.purpleSpecies} 种
                      </span>
                      <span>·</span>
                      <span>已识 {namedTotal.toLocaleString('zh-CN')} 条</span>
                    </span>
                  ) : (
                    '开启鱼名识别后自动汇总全鱼种排行'
                  )}
                </div>
              </div>
            </div>

            {/* 鱼种固有品质分布条（无外框，底部分割线） */}
            {totalCatches > 0 && (() => {
              const goldCnt = Math.min(totalCatches, raritySummary.goldCount);
              const purpleCnt = Math.min(Math.max(0, totalCatches - goldCnt), raritySummary.purpleCount);
              const namedNormalCnt = allSpeciesRows.reduce(
                (sum, row) => sum + (row.rarity === 'normal' ? row.count : 0),
                0,
              );
              const normalCnt = Math.min(Math.max(0, totalCatches - goldCnt - purpleCnt), namedNormalCnt);
              const unknownQualityCnt = Math.max(0, totalCatches - goldCnt - purpleCnt - normalCnt);
              const normalPct = Math.round((normalCnt / totalCatches) * 1000) / 10;
              const unknownPct = Math.round((unknownQualityCnt / totalCatches) * 1000) / 10;
              const purplePct = Math.round((purpleCnt / totalCatches) * 1000) / 10;
              const goldPct = Math.round((goldCnt / totalCatches) * 1000) / 10;
              return (
                <section className="pb-5 border-b border-border space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-[14px] font-semibold text-text-primary">鱼种固有品质分布</h2>
                    <span className="text-[12px] tabular-nums text-text-muted">
                      共 {totalCatches.toLocaleString('zh-CN')} 条
                      {totalRadiant > 0 ? ` · 其中焕彩个体 ${totalRadiant.toLocaleString('zh-CN')} 条` : ''}
                    </span>
                  </div>
                  <div className="flex h-2 overflow-hidden rounded-full bg-bg-panel gap-0.5">
                    {normalPct > 0 && (
                      <span
                        className="block h-full bg-text-muted/35"
                        style={{ width: `${normalPct}%` }}
                      />
                    )}
                    {unknownPct > 0 && (
                      <span
                        className="block h-full bg-border-strong"
                        style={{ width: `${unknownPct}%` }}
                      />
                    )}
                    {purplePct > 0 && (
                      <span
                        className="block h-full bg-purple-500"
                        style={{ width: `${purplePct}%` }}
                      />
                    )}
                    {goldPct > 0 && (
                      <span
                        className="block h-full bg-amber-500"
                        style={{ width: `${goldPct}%` }}
                      />
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-[12px] tabular-nums text-text-secondary">
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-2 w-2 rounded-full bg-text-muted/45" />
                      普通 {normalCnt.toLocaleString('zh-CN')} ({normalPct}%)
                    </span>
                    {unknownQualityCnt > 0 && (
                      <span className="inline-flex items-center gap-1.5">
                        <span className="h-2 w-2 rounded-full bg-border-strong" />
                        品质未识别 {unknownQualityCnt.toLocaleString('zh-CN')} ({unknownPct}%)
                      </span>
                    )}
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-2 w-2 rounded-full bg-purple-500" />
                      紫色品质 {purpleCnt.toLocaleString('zh-CN')} ({purplePct}%)
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-2 w-2 rounded-full bg-amber-500" />
                      金色品质 {goldCnt.toLocaleString('zh-CN')} ({goldPct}%)
                    </span>
                  </div>
                </section>
              );
            })()}

            {/* 鱼种累计排行榜（Artideck 04b flush table.mp-table） */}
            <section className="pb-5 border-b border-border space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-[15px] font-semibold text-text-primary">全周期鱼种排行榜</h2>
                  <p className="mt-0.5 text-[12px] text-text-muted">
                    统计全部钓鱼模式（含常驻辅助自动提竿）累计识别到的鱼类数量与占比
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-text-muted" />
                    <input
                      type="text"
                      value={speciesQuery}
                      onChange={(e) => setSpeciesQuery(e.target.value)}
                      placeholder="搜索鱼名…"
                      className="mp-input !h-8 w-36 pl-8 pr-2.5 text-[12px]"
                    />
                  </div>
                  <Segmented
                    label="鱼种排序"
                    value={speciesSort}
                    onChange={setSpeciesSort}
                    options={
                      [
                        ['count', '按数量'],
                        ['rarity', '按品质'],
                        ['recent', '按最近'],
                      ] as const
                    }
                  />
                </div>
              </div>

              {loading && !data ? (
                <div className="py-10 text-center text-sm text-text-muted">正在读取统计数据…</div>
              ) : speciesRows.length === 0 ? (
                <div className="py-8 text-center text-xs text-text-muted">
                  <Sparkles className="mx-auto mb-2 h-6 w-6 text-text-muted/60" />
                  <p>
                    {speciesQuery || speciesRarityFilter !== 'all'
                      ? '当前搜索或品质筛选条件下暂无匹配的鱼种记录。'
                      : '暂无鱼种统计记录。开始钓鱼后，这里会自动累计每种鱼的钓获数量与最近钓获时间。'}
                  </p>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="mp-table">
                    <thead>
                      <tr>
                        <th className="w-10">#</th>
                        <th>鱼种</th>
                        <th className="r w-28">数量</th>
                        <th className="w-40 hidden sm:table-cell">占比</th>
                        <th className="r w-36 hidden md:table-cell">最近钓获</th>
                      </tr>
                    </thead>
                    <tbody>
                      {speciesRows.map((row, idx) => {
                        const sharePct =
                          namedTotal > 0 ? Math.round((row.count / namedTotal) * 1000) / 10 : 0;
                        const barPct =
                          namedTotal > 0
                            ? Math.min(100, Math.max(4, Math.round((row.count / maxSpeciesCount) * 100)))
                            : 0;
                        const rareMeta = row.rarity !== 'normal' ? FISH_RARITY_META[row.rarity] : null;
                        return (
                          <tr key={row.name}>
                            <td className="text-xs font-semibold tabular-nums text-text-muted">
                              {idx + 1}
                            </td>
                            <td>
                              <div className="flex items-center gap-2 min-w-0">
                                <span className="mp-medallion mp-medallion-sm">
                                  <ItemIcon
                                    name={row.name}
                                    size={18}
                                    fallback={<Fish className="h-3.5 w-3.5 text-text-muted/70" />}
                                  />
                                </span>
                                <span
                                  className={clsx(
                                    'font-medium truncate',
                                    rareMeta ? rareMeta.textClass : 'text-text-primary',
                                  )}
                                >
                                  {row.name}
                                </span>
                                <FishRarityBadge rarity={row.rarity} verbose />
                                <RadiantBadge count={row.radiantCount} />
                              </div>
                            </td>
                            <td className="r tabular-nums">
                              <strong
                                className={
                                  rareMeta ? rareMeta.countClass : 'font-semibold text-text-primary'
                                }
                              >
                                {row.count.toLocaleString('zh-CN')}
                              </strong>{' '}
                              <span className="text-xs text-text-muted">条</span>
                            </td>
                            <td className="hidden sm:table-cell">
                              <div className="flex items-center gap-2">
                                <div className="flex-1 h-1.5 overflow-hidden rounded-full bg-bg-panel">
                                  <div
                                    className={clsx(
                                      'h-full rounded-full',
                                      rareMeta ? rareMeta.barClass : 'bg-accent',
                                    )}
                                    style={{ width: `${barPct}%` }}
                                  />
                                </div>
                                <span className="w-10 text-right text-xs tabular-nums text-text-muted">
                                  {sharePct}%
                                </span>
                              </div>
                            </td>
                            <td className="r text-xs tabular-nums text-text-muted hidden md:table-cell">
                              {formatDateTime(row.lastCaughtAt)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            {/* 分模式效率对比（Artideck flush table.mp-table） */}
            <section className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-[15px] font-semibold text-text-primary">各钓鱼模式统计对比</h2>
                  <p className="mt-0.5 text-[12px] text-text-muted">
                    对比定点、海岸巡逻、星空街市绕桥与常驻自动提竿的累计渔获、紫金品质与效率
                  </p>
                </div>
                {totals?.first_recorded_at && (
                  <span className="text-[12px] text-text-muted tabular-nums">
                    首次记录：{formatDateTime(totals.first_recorded_at)}
                  </span>
                )}
              </div>

              <div className="overflow-x-auto">
                <table className="mp-table">
                  <thead>
                    <tr>
                      <th>模式</th>
                      <th className="r">场次</th>
                      <th className="r">钓获</th>
                      <th className="r hidden sm:table-cell">紫金 / 焕彩</th>
                      <th className="r hidden md:table-cell">效率 / 耗时</th>
                    </tr>
                  </thead>
                  <tbody>
                    {modeRows.map(
                      ({ mode, meta, record, goldQuality, purpleQuality, cph, goldRate: modeGoldRate }) => (
                        <tr key={mode}>
                          <td>
                            <div className="flex items-center gap-2">
                              <span className={clsx('rounded px-1.5 py-0.5 text-[11px] font-medium shrink-0', meta.tone)}>
                                {meta.shortLabel}
                              </span>
                              <div className="min-w-0">
                                <div className="font-medium text-text-primary">{meta.label}</div>
                                <div className="text-[11px] text-text-muted truncate max-w-[260px]">
                                  {meta.desc}
                                </div>
                              </div>
                            </div>
                          </td>
                          <td className="r tabular-nums text-text-secondary">{record.sessions} 次</td>
                          <td className="r tabular-nums">
                            <strong className="font-semibold text-text-primary">
                              {record.catches.toLocaleString('zh-CN')}
                            </strong>{' '}
                            <span className="text-xs text-text-muted">条</span>
                            {record.gold_catches > 0 && (
                              <div className="text-[11px] text-amber-700 dark:text-amber-300">
                                金边 {record.gold_catches}（{modeGoldRate}%）
                              </div>
                            )}
                          </td>
                          <td className="r tabular-nums text-xs hidden sm:table-cell">
                            <span className={clsx('font-medium', FISH_RARITY_META.gold.textClass)}>
                              金 {goldQuality}
                            </span>
                            <span className="mx-1 text-text-muted">·</span>
                            <span className={clsx('font-medium', FISH_RARITY_META.purple.textClass)}>
                              紫 {purpleQuality}
                            </span>
                            {(record.radiant_catches ?? 0) > 0 && (
                              <>
                                <span className="mx-1 text-text-muted">·</span>
                                <span className="font-medium text-fuchsia-700 dark:text-fuchsia-300">
                                  焕 {record.radiant_catches}
                                </span>
                              </>
                            )}
                          </td>
                          <td className="r tabular-nums text-xs text-text-secondary hidden md:table-cell">
                            <div>{cph > 0 ? `${cph} 条/时` : '—'}</div>
                            <div className="text-text-muted">{formatDuration(record.duration_secs)}</div>
                          </td>
                        </tr>
                      ),
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        )}
      </div>

      <ConfirmDialog
        open={clearConfirmOpen}
        title="清空本地钓鱼统计"
        message="确定要清空所有本地钓鱼统计记录吗？此操作无法撤销，建议先点击「导出 JSON」备份。"
        confirmText="确认清空"
        cancelText="取消"
        destructive
        onConfirm={() => {
          setClearConfirmOpen(false);
          void handleClear();
        }}
        onCancel={() => setClearConfirmOpen(false)}
      />
    </div>
  );
}
