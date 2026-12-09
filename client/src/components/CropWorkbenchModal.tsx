import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useSaveWorkbenchProgress } from '@/hooks/useSaveWorkbenchProgress';
import { SelectDropdown } from './ui/SelectDropdown';
import clsx from 'clsx';
import {
  AlertTriangle,
  ArrowUpRight,
  Award,
  Check,
  Clock,
  Coins,
  FlaskConical,
  Flower2,
  Grid3X3,
  Info,
  Minus,
  Package,
  Plus,
  Search,
  Sparkles,
  Sprout,
  Store,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import { cropMarketWindowInfo } from '@/stores/accountStateStore';
import {
  CROP_CATALOG,
  CROP_MARKET_CONSTANTS,
  FERTILIZER_MATERIALS,
  FERTILIZER_TYPES,
  MUTANT_COLOR_TAGS,
  PLANTING_LEVELS,
  RADIANT_PITY_TABLE,
  evaluateCropMarketPlan,
  evaluateFertilizerBlend,
  evaluateRadiantProbabilities,
  getColorTagDisplay,
  getColorTagInfo,
  getFertilizerTiersForLevel,
  recommendFertilizerCombos,
  type FertilizerId,
  type FertilizerInputItem,
  type MaterialRank,
  type MutantColorTag,
} from '@/utils/cropPlanting';
import {
  getFlowerDisplayName,
  getFlowerZhDisplayName,
  type FlowerColorId,
  type FlowerFamilyId,
} from '@/utils/flowerHybrid';
import { ItemIcon } from './ui/ItemIcon';

const CROP_OWNED_KEY = 'maapetit-crop-owned-v1';
const CROP_META_KEY = 'maapetit-crop-meta-v1';

export type CropWorkbenchTab = 'radiant' | 'fertilizer' | 'market' | 'progress';
type FormationId = 'giant' | 'alien' | 'king' | 'radiant';

export interface CropWorkbenchModalProps {
  open: boolean;
  onClose: () => void;
  initialTab?: CropWorkbenchTab;
  onJumpToFlower?: (family: FlowerFamilyId, color: FlowerColorId) => void;
  /** Desktop sidebar renders full-bleed PageShell; mobile keeps ModalShell. */
  variant?: 'modal' | 'page';
}

interface StoredCropMeta {
  plantingLevel: number;
  pityCount: number;
}

const FERTILIZER_MATERIAL_ICONS: Record<string, string> = {
  crop_fruit: '草莓',
  wood_flower_ore: '碎木',
  grass: '杂草',
  fish_bug_sea: '小黄鱼',
  beach_shell: '贝壳',
  mushroom: '蘑菇',
  bush: '灌木',
  tree: '树',
  resin: '树胶',
};

const PLANTING_LEVEL_ICONS: Record<number, readonly string[]> = {
  1: ['水稻', '辣椒'],
  2: ['硕果累累肥', '小麦', '番茄'],
  3: ['精品提质肥', '土豆', '胡萝卜', '菠萝'],
  4: ['甜瓜', '玉米'],
  5: ['速生促根肥', '卷心菜', '茄子'],
  6: ['黄瓜', '草莓'],
};

function loadOwnedFruits(): Set<number> {
  try {
    const raw = localStorage.getItem(CROP_OWNED_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return new Set(parsed.filter((v): v is number => typeof v === 'number'));
      }
    }
  } catch {
    // 忽略损坏缓存
  }
  return new Set();
}

function loadCropMeta(): StoredCropMeta {
  try {
    const raw = localStorage.getItem(CROP_META_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<StoredCropMeta>;
      return {
        plantingLevel: Math.max(1, Math.min(12, Number(parsed.plantingLevel) || 6)),
        pityCount: Math.max(0, Math.min(4, Number(parsed.pityCount) || 0)),
      };
    }
  } catch {
    // 忽略损坏缓存
  }
  return { plantingLevel: 6, pityCount: 0 };
}

function formatDuration(minutes: number, isZh: boolean): string {
  if (minutes <= 0) return isZh ? '0 分钟' : '0m';
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (isZh) {
    if (h > 0 && m > 0) return `${h} 小时 ${m} 分钟`;
    if (h > 0) return `${h} 小时`;
    return `${m} 分钟`;
  }
  if (h > 0 && m > 0) return `${h}h ${m}m`;
  if (h > 0) return `${h}h`;
  return `${m}m`;
}

export function CropWorkbenchModal({
  open,
  onClose,
  initialTab = 'radiant',
  onJumpToFlower,
  variant = 'modal',
}: CropWorkbenchModalProps) {
  const { t, i18n } = useTranslation();
  const isZh = (i18n.language || 'zh-CN').toLowerCase().startsWith('zh');
  const isPage = variant === 'page';

  const [tab, setTab] = useState<CropWorkbenchTab>(initialTab);
  const [now, setNow] = useState(() => Date.now());

  // 持久化状态：种植等级、梦幻果王保底计数、153 种果实图鉴
  const [ownedFruits, setOwnedFruits] = useState<Set<number>>(() => loadOwnedFruits());
  const [meta, setMeta] = useState<StoredCropMeta>(() => loadCropMeta());
  const plantingLevel = meta.plantingLevel;
  const pityCount = meta.pityCount;

  // Tab 1：作物阵型与焕彩果王诱变（默认选中列表第一项小麦）
  const [selectedSeedId, setSelectedSeedId] = useState<number>(CROP_CATALOG[0]?.seedId ?? 30212);
  const [cropSearch, setCropSearch] = useState('');
  const [radiantSubView, setRadiantSubView] = useState<'forms' | 'formations'>('forms');
  const [formFilter, setFormFilter] = useState<'all' | 'base' | 'radiant'>('all');
  const [progressFilter, setProgressFilter] = useState<'all' | 'incomplete' | 'radiant'>('all');
  const [formationId, setFormationId] = useState<FormationId>('radiant');
  const [selectedMutantIdx, setSelectedMutantIdx] = useState<number>(0);
  const [surroundingTags, setSurroundingTags] = useState<Record<MutantColorTag, number>>({
    变异红: 0,
    变异黄: 0,
    变异绿: 0,
    变异青: 0,
    变异蓝: 0,
    变异紫: 0,
  });

  // Tab 2：肥料桶 N-P-K 配肥计算器
  const [targetFertilizer, setTargetFertilizer] = useState<FertilizerId>('SUPERIOR');
  const [targetBags, setTargetBags] = useState<number>(20);
  const [blendInputs, setBlendInputs] = useState<FertilizerInputItem[]>([
    { materialId: 'withered', rank: 0, count: 2 },
    { materialId: 'crop_fruit', rank: 0, count: 14 },
  ]);

  // Tab 3：格连菜市行情与出货收益
  const marketCrops = useMemo(() => CROP_CATALOG.filter((c) => c.inCropMarket), []);
  const [marketSeedId, setMarketSeedId] = useState<number>(marketCrops[0]?.seedId ?? 30212);
  const [marketQty, setMarketQty] = useState<number>(60);
  const [isCurrentPeriod, setIsCurrentPeriod] = useState<boolean>(true);
  const [ownPricePct, setOwnPricePct] = useState<number>(135);
  const [friendPricePct, setFriendPricePct] = useState<number>(240);
  const [dailyUsed, setDailyUsed] = useState<number>(0);
  const [useKingUnit, setUseKingUnit] = useState<boolean>(false);

  const prevInitialTabRef = useRef<CropWorkbenchTab>(initialTab);
  useEffect(() => {
    if (!open) return;
    setNow(Date.now());
    if (!isPage || prevInitialTabRef.current !== initialTab) {
      setTab(initialTab);
      prevInitialTabRef.current = initialTab;
    }
  }, [open, initialTab, isPage]);

  useEffect(() => {
    if (!open) return;
    const timer = window.setInterval(() => setNow(Date.now()), 30000);
    return () => {
      window.clearInterval(timer);
    };
  }, [open]);

  useEffect(() => {
    if (!open || isPage) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, isPage, onClose]);

  const saveFailed = useSaveWorkbenchProgress(CROP_OWNED_KEY, ownedFruits, open);

  useEffect(() => {
    try {
      localStorage.setItem(CROP_META_KEY, JSON.stringify(meta));
    } catch {
      // 忽略存储限制
    }
  }, [meta]);

  const selectedCrop = useMemo(
    () => CROP_CATALOG.find((c) => c.seedId === selectedSeedId) ?? CROP_CATALOG[0],
    [selectedSeedId],
  );
  const selectedMutant = selectedCrop.mutants[selectedMutantIdx] ?? selectedCrop.mutants[0];

  const radiantEval = useMemo(
    () => evaluateRadiantProbabilities(selectedCrop, pityCount, surroundingTags),
    [selectedCrop, pityCount, surroundingTags],
  );

  const fertilizerTiers = useMemo(
    () => getFertilizerTiersForLevel(plantingLevel),
    [plantingLevel],
  );
  const effectiveTargetBags = useMemo(() => {
    const maxBags = fertilizerTiers[fertilizerTiers.length - 1]?.bags ?? 15;
    return Math.min(targetBags, maxBags);
  }, [fertilizerTiers, targetBags]);

  const blendEval = useMemo(
    () => evaluateFertilizerBlend(plantingLevel, blendInputs),
    [plantingLevel, blendInputs],
  );
  const recommendedCombos = useMemo(
    () => recommendFertilizerCombos(plantingLevel, targetFertilizer, effectiveTargetBags),
    [plantingLevel, targetFertilizer, effectiveTargetBags],
  );

  const marketCrop = useMemo(
    () => marketCrops.find((c) => c.seedId === marketSeedId) ?? marketCrops[0],
    [marketCrops, marketSeedId],
  );
  const marketWindow = useMemo(() => cropMarketWindowInfo(now), [now]);
  const marketPlan = useMemo(
    () =>
      evaluateCropMarketPlan({
        crop: marketCrop,
        quantity: marketQty,
        isCurrentPeriod,
        ownPricePct,
        friendPricePct,
        dailyUsedSoFar: dailyUsed,
        useKingUnit,
      }),
    [marketCrop, marketQty, isCurrentPeriod, ownPricePct, friendPricePct, dailyUsed, useKingUnit],
  );

  // 图鉴进度统计
  const totalFruitsCount = useMemo(
    () => CROP_CATALOG.reduce((s, c) => s + c.fruits.length, 0),
    [],
  );
  const totalRadiantCount = useMemo(
    () => CROP_CATALOG.reduce((s, c) => s + c.mutants.length, 0),
    [],
  );
  const ownedRadiantCount = useMemo(
    () =>
      CROP_CATALOG.reduce(
        (s, c) => s + c.mutants.filter((m) => ownedFruits.has(m.fruitId)).length,
        0,
      ),
    [ownedFruits],
  );
  const ownedPct = Math.round((ownedFruits.size / Math.max(1, totalFruitsCount)) * 100);

  const applyOptimalSurroundingForMutant = (idx: number) => {
    const m = selectedCrop.mutants[idx];
    if (!m) return;
    setSelectedMutantIdx(idx);
    const next: Record<MutantColorTag, number> = {
      变异红: 0,
      变异黄: 0,
      变异绿: 0,
      变异青: 0,
      变异蓝: 0,
      变异紫: 0,
    };
    const primaryTag = m.colorTags[0];
    if (primaryTag) {
      next[primaryTag] = m.tagThreshold;
    }
    setSurroundingTags(next);
  };

  const updateBlendMaterial = (materialId: string, rank: MaterialRank, delta: number) => {
    setBlendInputs((prev) => {
      const idx = prev.findIndex((it) => it.materialId === materialId && it.rank === rank);
      if (idx === -1) {
        if (delta <= 0) return prev;
        return [...prev, { materialId, rank, count: delta }];
      }
      const nextCount = Math.max(0, prev[idx].count + delta);
      if (nextCount === 0) {
        return prev.filter((_, i) => i !== idx);
      }
      const copy = [...prev];
      copy[idx] = { ...copy[idx], count: nextCount };
      return copy;
    });
  };

  const toggleOwnedFruit = (fruitId: number) => {
    setOwnedFruits((prev) => {
      const next = new Set(prev);
      if (next.has(fruitId)) next.delete(fruitId);
      else next.add(fruitId);
      return next;
    });
  };

  const toggleWholeCropOwned = (seedId: number, markAll: boolean) => {
    const crop = CROP_CATALOG.find((c) => c.seedId === seedId);
    if (!crop) return;
    setOwnedFruits((prev) => {
      const next = new Set(prev);
      for (const f of crop.fruits) {
        if (markAll) next.add(f.id);
        else next.delete(f.id);
      }
      return next;
    });
  };

  if (!open && !isPage) return null;

  const rankLabels = isZh ? ['普通', '良', '特优(紫)', '特等(金)'] : ['Normal', 'Good', 'Purple', 'Gold'];

  if (isPage) {
    const cropQuery = cropSearch.trim().toLowerCase();
    const filteredCrops = cropQuery
      ? CROP_CATALOG.filter((c) => c.name.toLowerCase().includes(cropQuery))
      : CROP_CATALOG;
    const totalSurrounding = Object.values(surroundingTags).reduce((a, b) => a + b, 0);
    const activeMutantEval = radiantEval.entries[selectedMutantIdx] ?? radiantEval.entries[0];
    const activeColorTagInfo = selectedMutant?.colorTags[0]
      ? getColorTagInfo(selectedMutant.colorTags[0])
      : null;

    const formationCells: Array<{ label: string; sub: string; tone: string }> =
      formationId === 'giant'
        ? [
            { label: '同种', sub: '相邻', tone: 'bg-emerald-500/12 border-emerald-500/40 text-emerald-700 dark:text-emerald-300' },
            { label: '同种', sub: '相邻', tone: 'bg-emerald-500/12 border-emerald-500/40 text-emerald-700 dark:text-emerald-300' },
            { label: '空/他', sub: '可选', tone: 'bg-bg-panel border-border text-text-muted' },
            { label: '同种', sub: '相邻', tone: 'bg-emerald-500/12 border-emerald-500/40 text-emerald-700 dark:text-emerald-300' },
            { label: '丰硕', sub: '目标', tone: 'bg-[var(--mp-accent-soft)] border-accent text-accent' },
            { label: '同种', sub: '相邻', tone: 'bg-emerald-500/12 border-emerald-500/40 text-emerald-700 dark:text-emerald-300' },
            { label: '空/他', sub: '可选', tone: 'bg-bg-panel border-border text-text-muted' },
            { label: '同种', sub: '相邻', tone: 'bg-emerald-500/12 border-emerald-500/40 text-emerald-700 dark:text-emerald-300' },
            { label: '同种', sub: '相邻', tone: 'bg-emerald-500/12 border-emerald-500/40 text-emerald-700 dark:text-emerald-300' },
          ]
        : formationId === 'alien'
          ? [
              { label: '异种', sub: '混种', tone: 'bg-amber-500/12 border-amber-500/40 text-amber-700 dark:text-amber-300' },
              { label: '异种', sub: '混种', tone: 'bg-amber-500/12 border-amber-500/40 text-amber-700 dark:text-amber-300' },
              { label: '异种', sub: '混种', tone: 'bg-amber-500/12 border-amber-500/40 text-amber-700 dark:text-amber-300' },
              { label: '异种', sub: '混种', tone: 'bg-amber-500/12 border-amber-500/40 text-amber-700 dark:text-amber-300' },
              { label: '奇异', sub: '中心', tone: 'bg-[var(--mp-accent-soft)] border-accent text-accent' },
              { label: '异种', sub: '混种', tone: 'bg-amber-500/12 border-amber-500/40 text-amber-700 dark:text-amber-300' },
              { label: '异种', sub: '混种', tone: 'bg-amber-500/12 border-amber-500/40 text-amber-700 dark:text-amber-300' },
              { label: '异种', sub: '混种', tone: 'bg-amber-500/12 border-amber-500/40 text-amber-700 dark:text-amber-300' },
              { label: '异种', sub: '混种', tone: 'bg-amber-500/12 border-amber-500/40 text-amber-700 dark:text-amber-300' },
            ]
          : formationId === 'king'
            ? [
                { label: '空', sub: '外围', tone: 'bg-bg-panel border-border text-text-muted' },
                { label: '空', sub: '外围', tone: 'bg-bg-panel border-border text-text-muted' },
                { label: '空', sub: '外围', tone: 'bg-bg-panel border-border text-text-muted' },
                { label: '空', sub: '外围', tone: 'bg-bg-panel border-border text-text-muted' },
                { label: '果王', sub: '2×2 核', tone: 'bg-[var(--mp-accent-soft)] border-accent text-accent' },
                { label: '丰硕', sub: '保留', tone: 'bg-emerald-500/12 border-emerald-500/40 text-emerald-700 dark:text-emerald-300' },
                { label: '空', sub: '外围', tone: 'bg-bg-panel border-border text-text-muted' },
                { label: '奇异', sub: '保留', tone: 'bg-amber-500/12 border-amber-500/40 text-amber-700 dark:text-amber-300' },
                { label: '同种', sub: '2×2', tone: 'bg-bg-elevated border-border-strong text-text-primary' },
              ]
            : [
                { label: '诱变', sub: '周围 1 格', tone: 'bg-rose-500/12 border-rose-500/40 text-rose-700 dark:text-rose-300' },
                { label: '诱变', sub: '周围 1 格', tone: 'bg-rose-500/12 border-rose-500/40 text-rose-700 dark:text-rose-300' },
                { label: '诱变', sub: '周围 1 格', tone: 'bg-rose-500/12 border-rose-500/40 text-rose-700 dark:text-rose-300' },
                { label: '诱变', sub: '周围 1 格', tone: 'bg-rose-500/12 border-rose-500/40 text-rose-700 dark:text-rose-300' },
                { label: '王', sub: '中心目标', tone: 'bg-[var(--mp-accent-soft)] border-accent text-accent' },
                { label: '丰', sub: '保留不收', tone: 'bg-emerald-500/12 border-emerald-500/40 text-emerald-700 dark:text-emerald-300' },
                { label: '诱变', sub: '周围 1 格', tone: 'bg-rose-500/12 border-rose-500/40 text-rose-700 dark:text-rose-300' },
                { label: '奇', sub: '保留不收', tone: 'bg-amber-500/12 border-amber-500/40 text-amber-700 dark:text-amber-300' },
                { label: '诱变', sub: '周围 1 格', tone: 'bg-rose-500/12 border-rose-500/40 text-rose-700 dark:text-rose-300' },
              ];

    return (
      <div
        className={clsx('@container flex h-full min-h-0 flex-col bg-bg-canvas overflow-hidden', !open && 'hidden')}
        aria-hidden={!open || undefined}
      >
        {saveFailed && (
          <p role="alert" className="shrink-0 border-b border-warning/30 bg-warning/10 px-6 py-2 text-sm text-warning">
            {t('common.workbenchSaveFailed')}
          </p>
        )}

        {/* Artideck 64px Page Header with 4 flush underline tabs (03b / 03b2 / 03c / 03d / 03e) */}
        <header className="mp-page-header">
          <div className="mp-page-header-left">
            <h1 className="mp-page-title">{t('redesign.nav.crop')}</h1>
            <nav className="mp-tabs" role="tablist">
              {(
                [
                  { id: 'radiant', label: t('cropWorkbench.tabRadiant') },
                  { id: 'fertilizer', label: t('cropWorkbench.tabFertilizer') },
                  { id: 'market', label: t('cropWorkbench.tabMarket') },
                  {
                    id: 'progress',
                    label: t('cropWorkbench.tabProgress'),
                    badge: `${ownedFruits.size}/${totalFruitsCount}`,
                  },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={tab === item.id}
                  onClick={() => setTab(item.id)}
                  className={clsx('mp-tab', tab === item.id && 'active')}
                >
                  <span>{item.label}</span>
                  {'badge' in item && item.badge && (
                    <span className="mp-tab-count">{item.badge}</span>
                  )}
                </button>
              ))}
            </nav>
          </div>
          <div className="mp-page-header-right">
            <div className="inline-flex items-center gap-1.5 text-[12px] text-text-muted">
              <span className="hidden md:inline whitespace-nowrap">种植等级</span>
              <SelectDropdown
                value={String(plantingLevel)}
                ariaLabel="种植等级"
                className="w-[92px]"
                triggerClassName="!h-8 text-[12px] tabular-nums font-medium"
                minMenuWidth={132}
                onChange={(val) =>
                  setMeta((prev) => ({ ...prev, plantingLevel: Number(val) }))
                }
                options={PLANTING_LEVELS.map((lv) => ({
                  value: String(lv.level),
                  label: `Lv.${lv.level}`,
                  description: `单桶上限 ${lv.maxFertilizerBags} 袋`,
                }))}
              />
            </div>
          </div>
        </header>

        {/* Tab 1: Artideck 03b / 03b2 (196px searchable 17-crop list + fluid table/formations + 320px detail guide) */}
        {tab === 'radiant' && (
          <div className="flex-1 min-h-0 flex overflow-hidden">
            {/* Left 196px / 160px crop nav */}
            <aside className="w-[196px] max-lg:w-[160px] shrink-0 border-r border-border p-3 flex flex-col gap-2 overflow-hidden bg-bg-canvas">
              <div className="relative shrink-0">
                <Search className="w-3.5 h-3.5 text-text-muted absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={cropSearch}
                  onChange={(e) => setCropSearch(e.target.value)}
                  placeholder="搜索 17 种作物"
                  className="mp-input w-full !h-8 pl-8 pr-2.5 text-[12px]"
                />
              </div>
              <div className="flex-1 min-h-0 overflow-y-auto space-y-0.5 pr-0.5">
                {filteredCrops.map((crop) => {
                  const active = crop.seedId === selectedCrop.seedId;
                  return (
                    <button
                      key={crop.seedId}
                      type="button"
                      onClick={() => {
                        setSelectedSeedId(crop.seedId);
                        setSelectedMutantIdx(0);
                      }}
                      className={clsx(
                        'w-full h-8 px-2 rounded-[6px] flex items-center justify-between gap-2 text-[13px] transition-colors',
                        active
                          ? 'bg-[var(--mp-selected-bg)] text-accent-hover dark:text-accent font-semibold'
                          : 'text-text-secondary hover:bg-bg-hover hover:text-text-primary',
                      )}
                    >
                      <span className="inline-flex items-center gap-2 min-w-0">
                        <ItemIcon name={crop.name} size={18} />
                        <span className="truncate">{crop.name}</span>
                      </span>
                      <span className="text-[11px] text-text-muted shrink-0">
                        {crop.singleDay ? '单日' : '多茬'}
                      </span>
                    </button>
                  );
                })}
              </div>
            </aside>

            {/* Middle fluid pane */}
            <section
              className={clsx(
                'flex-1 min-w-0 overflow-y-auto bg-bg-canvas',
                radiantSubView === 'formations' ? 'p-4 space-y-3' : 'p-5 space-y-5',
              )}
            >
              <div
                className={clsx(
                  'flex flex-wrap items-center justify-between gap-3 border-b border-border',
                  radiantSubView === 'formations' ? 'pb-3' : 'pb-4',
                )}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <ItemIcon name={selectedCrop.name} size={26} />
                  <div className="min-w-0">
                    <h2 className="text-[17px] font-semibold text-text-primary truncate">
                      {selectedCrop.name}
                    </h2>
                    <p className="text-[12px] text-text-muted tabular-nums">
                      {selectedCrop.singleDay ? '单日收成' : `多茬 · ${selectedCrop.rounds} 轮`} · 普通{' '}
                      {selectedCrop.basePrice} / 果王 {selectedCrop.kingPrice} / 稀有材质{' '}
                      {selectedCrop.materialPrice} 碎钱
                    </p>
                  </div>
                </div>
                <div className="mp-segmented shrink-0">
                  <button
                    type="button"
                    onClick={() => setRadiantSubView('forms')}
                    className={clsx('mp-seg-item', radiantSubView === 'forms' && 'active')}
                  >
                    9 种形态与保底
                  </button>
                  <button
                    type="button"
                    onClick={() => setRadiantSubView('formations')}
                    className={clsx('mp-seg-item', radiantSubView === 'formations' && 'active')}
                  >
                    4 种摆法与九宫格模拟
                  </button>
                </div>
              </div>

              {radiantSubView === 'forms' ? (
                <>
                  {/* 9-form flush table (03b) */}
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[13px] font-semibold text-text-primary">
                        果实形态与售价
                      </span>
                      <div className="mp-segmented">
                        {(
                          [
                            ['all', `全部 ${selectedCrop.fruits.length}`],
                            ['base', '基础 5'],
                            ['radiant', '焕彩 4'],
                          ] as const
                        ).map(([id, label]) => (
                          <button
                            key={id}
                            type="button"
                            onClick={() => setFormFilter(id)}
                            className={clsx('mp-seg-item', formFilter === id && 'active')}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <table className="mp-table">
                      <thead>
                        <tr>
                          <th>果实名称</th>
                          <th>形态 / 诱变条件</th>
                          <th className="r">售价</th>
                          <th className="r w-20">图鉴</th>
                        </tr>
                      </thead>
                      <tbody>
                        {selectedCrop.fruits
                          .filter((f) => {
                            const isRad = selectedCrop.mutants.some((m) => m.fruitId === f.id);
                            if (formFilter === 'base') return !isRad;
                            if (formFilter === 'radiant') return isRad;
                            return true;
                          })
                          .map((fruit) => {
                            const mutantIdx = selectedCrop.mutants.findIndex(
                              (m) => m.fruitId === fruit.id,
                            );
                            const mutant =
                              mutantIdx >= 0 ? selectedCrop.mutants[mutantIdx] : null;
                            const isSelected = mutantIdx >= 0 && mutantIdx === selectedMutantIdx;
                            const isOwned = ownedFruits.has(fruit.id);
                            return (
                              <tr
                                key={fruit.id}
                                onClick={() => {
                                  if (mutantIdx >= 0) setSelectedMutantIdx(mutantIdx);
                                }}
                                className={clsx(
                                  mutantIdx >= 0 && 'cursor-pointer',
                                  isSelected && 'mp-tr-selected',
                                )}
                              >
                                <td>
                                  <div className="flex items-center gap-2 min-w-0">
                                    <ItemIcon name={fruit.name} size={20} />
                                    <span className="font-medium truncate">{fruit.name}</span>
                                    {mutant?.isMaterial && (
                                      <span className="mp-chip-gold px-1.5 py-0.5 rounded-full text-[10px] font-semibold shrink-0">
                                        稀有材质
                                      </span>
                                    )}
                                  </div>
                                </td>
                                <td className="text-xs text-text-secondary">
                                  {mutant ? (
                                    <span>
                                      周围 ≥{mutant.tagThreshold} 株{' '}
                                      {mutant.colorTags.map((tg) => getColorTagDisplay(tg)).join('/')}
                                    </span>
                                  ) : (
                                    <span className="text-text-muted">
                                      {fruit.name.startsWith('瘦小')
                                        ? '缺水或未照顾收获'
                                        : fruit.name.startsWith('奇异')
                                          ? '精品提质肥提升概率'
                                          : fruit.name.startsWith('丰硕')
                                            ? '硕果累累肥对其无效（仅 1 颗）'
                                            : fruit.name.startsWith('梦幻果王')
                                              ? '2×2 保留丰硕 + 奇异合成'
                                              : selectedCrop.singleDay
                                                ? '常规单日成熟'
                                                : `常规成熟（多茬 ${selectedCrop.rounds} 轮）`}
                                    </span>
                                  )}
                                </td>
                                <td className="r tabular-nums font-medium">{fruit.price}</td>
                                <td className="r">
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      toggleOwnedFruit(fruit.id);
                                    }}
                                    className={clsx(
                                      'h-6 px-2 rounded-[6px] border text-[11px] font-medium transition-colors',
                                      isOwned
                                        ? 'border-success/40 bg-success/12 text-success'
                                        : 'border-border bg-bg-elevated text-text-muted hover:text-text-primary',
                                    )}
                                  >
                                    {isOwned ? '已收集' : '未收集'}
                                  </button>
                                </td>
                              </tr>
                            );
                          })}
                      </tbody>
                    </table>
                  </div>

                  {/* Pity streak strip */}
                  <div className="pt-3 border-t border-border space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[13px] font-semibold text-text-primary">
                        {t('cropWorkbench.pityTitle')}
                      </span>
                      <span className="text-[13px] font-semibold text-accent tabular-nums">
                        下次焕彩概率 {Math.round(radiantEval.radiantTriggerProb * 100)}%
                      </span>
                    </div>
                    <div className="grid grid-cols-5 gap-2">
                      {RADIANT_PITY_TABLE.map((row) => {
                        const active = pityCount === row.commonCount;
                        return (
                          <button
                            key={row.commonCount}
                            type="button"
                            onClick={() =>
                              setMeta((prev) => ({ ...prev, pityCount: row.commonCount }))
                            }
                            className={clsx(
                              'py-2 px-2 rounded-[8px] border text-center transition-colors',
                              active
                                ? 'border-accent bg-[var(--mp-accent-soft)] text-accent font-semibold'
                                : 'border-border bg-bg-elevated text-text-secondary hover:border-border-strong',
                            )}
                          >
                            <div className="text-[11px]">连出 {row.commonCount} 普王</div>
                            <div className="text-[14px] font-semibold tabular-nums mt-0.5">
                              {row.radiantPct}%
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Compact inline induction guide & flower jump card when container < 940px (e.g. 1000×618 / 850×525 desktop) */}
                  {selectedMutant && activeMutantEval && (
                    <div className="@[940px]:hidden rounded-[12px] border border-border bg-bg-panel/50 p-4 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span className="mp-medallion shrink-0">
                            <ItemIcon name={selectedMutant.name} size={20} />
                          </span>
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="text-[14px] font-semibold text-text-primary">
                                {selectedMutant.name}
                              </span>
                              {selectedMutant.isMaterial && (
                                <span className="mp-chip-gold px-1.5 py-0.5 rounded-full text-[10px] font-semibold">
                                  稀有材质
                                </span>
                              )}
                            </div>
                            <p className="text-[11.5px] text-text-muted tabular-nums">
                              ≥{selectedMutant.tagThreshold} 株{' '}
                              {selectedMutant.colorTags.map((tg) => getColorTagDisplay(tg)).join('/')}{' '}
                              · 焕彩池 {(activeMutantEval.shareWhenRadiant * 100).toFixed(1)}% · 单次{' '}
                              {(activeMutantEval.overallProb * 100).toFixed(1)}%
                            </p>
                          </div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              applyOptimalSurroundingForMutant(selectedMutantIdx);
                              setRadiantSubView('formations');
                            }}
                            className="mp-btn mp-btn-sm mp-btn-primary"
                          >
                            <Wand2 className="w-3.5 h-3.5" />
                            <span>套用此色诱变阵</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => toggleOwnedFruit(selectedMutant.fruitId)}
                            className={clsx(
                              'mp-btn mp-btn-sm',
                              ownedFruits.has(selectedMutant.fruitId) &&
                                '!border-success/50 !text-success',
                            )}
                          >
                            <Check className="w-3.5 h-3.5" />
                            <span>
                              {ownedFruits.has(selectedMutant.fruitId) ? '已收录图鉴' : '标记已收录'}
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setTab('fertilizer')}
                            className="mp-btn mp-btn-sm"
                          >
                            <span>去配肥</span>
                          </button>
                        </div>
                      </div>

                      {activeColorTagInfo && (
                        <div className="space-y-2 border-l-2 border-accent/40 pl-3 text-[12px]">
                          <div className="text-text-secondary leading-5">
                            <strong className="text-text-primary">树木/灌木：</strong>
                            {activeColorTagInfo.treesAndBushes.join('、') || '—'}
                            <span className="mx-1.5 text-text-muted">·</span>
                            <strong className="text-text-primary">作物植株：</strong>
                            {activeColorTagInfo.crops.join('、') || '—'}
                          </div>
                          {activeColorTagInfo.flowerLinks.length > 0 && (
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-semibold text-text-primary text-[11.5px]">
                                可用杂交花色：
                              </span>
                              {activeColorTagInfo.flowerLinks.slice(0, 6).map((fl) => (
                                <button
                                  key={`${fl.family}:${fl.color}`}
                                  type="button"
                                  onClick={() => onJumpToFlower?.(fl.family, fl.color)}
                                  className="h-6 px-2 rounded-[6px] border border-border bg-bg-elevated hover:border-accent text-[11px] inline-flex items-center gap-1 text-text-primary"
                                >
                                  <ItemIcon
                                    name={getFlowerZhDisplayName(fl.family, fl.color)}
                                    size={14}
                                  />
                                  <span>{getFlowerDisplayName(fl.family, fl.color)}</span>
                                  {onJumpToFlower && <ArrowUpRight className="w-3 h-3 text-accent" />}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </>
              ) : (
                /* 03b2: 4 formations diagram + 4 radiant probability cards + 6-color steppers (2-pane wide layout) */
                <div className="space-y-4">
                  <div className="rounded-[12px] border border-border bg-bg-elevated p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="inline-flex items-center gap-1.5 text-[14px] font-semibold text-text-primary">
                          <ItemIcon name={selectedCrop.name} size={18} />
                          <span>4 种核心农作物摆法图解 · {selectedCrop.name}</span>
                        </div>
                        <p className="text-[11.5px] text-text-muted mt-0.5">
                          种植 12 级解锁：冲果王的中心格九宫格周围 1 格内，摆出对应颜色标签植株即可拉满诱变门槛
                        </p>
                      </div>
                      <div className="mp-segmented shrink-0">
                        {(
                          [
                            ['giant', '丰硕（同种巨大化）'],
                            ['alien', '奇异（混种防虫）'],
                            ['king', '2×2 梦幻果王'],
                            ['radiant', '焕彩果王诱变阵'],
                          ] as const
                        ).map(([id, label]) => (
                          <button
                            key={id}
                            type="button"
                            onClick={() => setFormationId(id)}
                            className={clsx('mp-seg-item', formationId === id && 'active')}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="flex flex-wrap lg:flex-nowrap items-stretch gap-4">
                      <div className="grid grid-cols-3 gap-1.5 p-2 rounded-[10px] border border-border bg-bg-panel shrink-0 self-center">
                        {formationCells.map((cell, idx) => (
                          <div
                            key={idx}
                            className={clsx(
                              'w-[54px] h-[50px] rounded-[8px] border flex flex-col items-center justify-center text-[11px] font-semibold',
                              cell.tone,
                            )}
                          >
                            <span>{cell.label}</span>
                            <span className="text-[9.5px] font-normal opacity-80">{cell.sub}</span>
                          </div>
                        ))}
                      </div>
                      <div className="flex-1 min-w-[240px] flex flex-col justify-between gap-2 text-[12px] text-text-secondary leading-5">
                        <div className="rounded-[8px] bg-bg-panel px-3 py-2">
                          <strong className="text-text-primary">中心「王」位站法：</strong>
                          目标冲果王格居中，右侧保留 1 株成熟「丰硕」、下方保留 1 株成熟「奇异」，其余外圈 6 格摆放对应颜色标签植株，即可在 8 邻域内拉满诱变门槛。
                        </div>
                        {activeColorTagInfo && (
                          <div className="rounded-[8px] bg-bg-panel px-3 py-2">
                            <strong className="text-text-primary">
                              {getColorTagDisplay(activeColorTagInfo.tag)}可用植株速查：
                            </strong>
                            树木/灌木（{activeColorTagInfo.treesAndBushes.slice(0, 4).join('、') || '—'}）；作物植株（
                            {activeColorTagInfo.crops.slice(0, 6).join('、') || '—'}）。
                          </div>
                        )}
                        <div className="rounded-[8px] bg-bg-panel px-3 py-2">
                          <strong className="text-text-primary">保底机制：</strong>
                          连续收获 0~4 次普通果王后，下次触发焕彩果王概率依次升至{' '}
                          <span className="font-semibold text-text-primary tabular-nums">
                            10% → 20% → 50% → 60% → 100%
                          </span>
                          。
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* 4 Radiant mutant probability simulator cards + 6 color steppers */}
                  <div className="rounded-[12px] border border-border bg-bg-elevated p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="inline-flex items-center gap-1.5 text-[14px] font-semibold text-text-primary">
                          <ItemIcon name={selectedCrop.name} size={18} />
                          <span>{selectedCrop.name} · 4 种焕彩果王诱变条件与九宫格模拟（最多 8 格）</span>
                        </div>
                        <p className="text-[11.5px] text-text-muted mt-0.5">
                          点卡片「模拟诱变」自动套用对应颜色门槛，或直接调节下方 6 色株数
                        </p>
                      </div>
                      <div className="flex items-center gap-2.5 shrink-0">
                        <span className="text-[12px] text-text-secondary tabular-nums">
                          已布置 {totalSurrounding} / 8 格
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setSurroundingTags({
                              变异红: 0,
                              变异黄: 0,
                              变异绿: 0,
                              变异青: 0,
                              变异蓝: 0,
                              变异紫: 0,
                            })
                          }
                          className="mp-btn mp-btn-sm"
                        >
                          全部归零
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                      {radiantEval.entries.map((entry, idx) => (
                        <div
                          key={entry.mutant.fruitId}
                          onClick={() => setSelectedMutantIdx(idx)}
                          className={clsx(
                            'cursor-pointer rounded-[10px] border p-3 space-y-2 transition-colors',
                            entry.boosted
                              ? 'border-[var(--mp-selected-border)] bg-bg-canvas shadow-[var(--mp-shadow-ctrl)]'
                              : 'border-border bg-bg-canvas hover:border-border-strong',
                          )}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1.5 min-w-0">
                              <ItemIcon name={entry.mutant.name} size={22} />
                              <span className="text-[13px] font-semibold text-text-primary truncate">
                                {entry.mutant.name}
                              </span>
                              {entry.mutant.isMaterial && (
                                <span className="mp-chip-gold px-1.5 py-0.5 rounded-full text-[10px] font-semibold shrink-0">
                                  稀有材质
                                </span>
                              )}
                              <span className="text-[11.5px] text-text-muted tabular-nums shrink-0">
                                {entry.mutant.price} 碎钱
                              </span>
                            </span>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                applyOptimalSurroundingForMutant(idx);
                              }}
                              className="h-6 px-2 rounded-[6px] border border-[var(--mp-selected-border)] bg-[var(--mp-accent-soft)] text-[11px] font-medium text-accent shrink-0"
                            >
                              模拟诱变
                            </button>
                          </div>
                          <div className="flex items-center justify-between gap-2 text-[11.5px] text-text-secondary tabular-nums">
                            <span className="inline-flex items-center gap-1 flex-wrap">
                              <span>周围 1 格需 ≥{entry.mutant.tagThreshold} 株</span>
                              {entry.mutant.colorTags.map((tg) => {
                                const info = getColorTagInfo(tg);
                                return (
                                  <span
                                    key={tg}
                                    className="px-1.5 py-0.2 rounded-full text-[10.5px] font-semibold leading-4"
                                    style={{ backgroundColor: info.bg, color: info.fg }}
                                  >
                                    {getColorTagDisplay(tg)}
                                  </span>
                                );
                              })}
                            </span>
                            <span
                              className={clsx(
                                'px-1.5 py-0.5 rounded-full text-[11px] font-medium shrink-0',
                                entry.boosted
                                  ? 'bg-success/12 text-success font-semibold'
                                  : 'bg-bg-panel text-text-muted',
                              )}
                            >
                              {entry.matchedCount}/{entry.mutant.tagThreshold}{' '}
                              {entry.boosted ? '已达门槛' : '未达门槛'}
                            </span>
                          </div>
                          <div className="flex items-center justify-between text-[11.5px] tabular-nums">
                            <span className="text-text-muted">焕彩池内占比</span>
                            <span className="font-semibold text-text-primary">
                              {(entry.shareWhenRadiant * 100).toFixed(1)}%{' '}
                              <span className="text-text-muted font-normal">
                                （综合 {(entry.overallProb * 100).toFixed(1)}%）
                              </span>
                            </span>
                          </div>
                          <div className="h-1.5 rounded-full bg-bg-panel overflow-hidden">
                            <div
                              className="h-full rounded-full bg-accent transition-all"
                              style={{ width: `${Math.round(entry.shareWhenRadiant * 100)}%` }}
                            />
                          </div>
                        </div>
                      ))}
                    </div>

                    {/* 6 color steppers */}
                    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 pt-1">
                      {MUTANT_COLOR_TAGS.map((info) => {
                        const count = surroundingTags[info.tag] ?? 0;
                        return (
                          <div
                            key={info.tag}
                            className={clsx(
                              'h-9 px-2 rounded-[8px] border flex items-center justify-between gap-1 text-[11.5px]',
                              count > 0
                                ? 'border-[var(--mp-selected-border)] bg-[var(--mp-accent-soft)]'
                                : 'border-border bg-bg-canvas',
                            )}
                          >
                            <span
                              className="px-1.5 py-0.5 rounded-full text-[10.5px] font-semibold leading-none shrink-0"
                              style={{ backgroundColor: info.bg, color: info.fg }}
                            >
                              {getColorTagDisplay(info.tag)}
                            </span>
                            <span className="inline-flex items-center gap-0.5 shrink-0">
                              <button
                                type="button"
                                disabled={count <= 0}
                                onClick={() =>
                                  setSurroundingTags((prev) => ({
                                    ...prev,
                                    [info.tag]: Math.max(0, (prev[info.tag] ?? 0) - 1),
                                  }))
                                }
                                className="w-5 h-5 rounded border border-border-strong bg-bg-elevated inline-flex items-center justify-center disabled:opacity-40"
                              >
                                <Minus className="w-3 h-3" />
                              </button>
                              <span className="w-4 text-center font-semibold tabular-nums">
                                {count}
                              </span>
                              <button
                                type="button"
                                disabled={totalSurrounding >= 8}
                                onClick={() =>
                                  setSurroundingTags((prev) => ({
                                    ...prev,
                                    [info.tag]: (prev[info.tag] ?? 0) + 1,
                                  }))
                                }
                                className="w-5 h-5 rounded border border-border-strong bg-bg-elevated inline-flex items-center justify-center disabled:opacity-40"
                              >
                                <Plus className="w-3 h-3" />
                              </button>
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}
            </section>

            {/* Right 320px detail & induction guide pane (03b forms sub-view only; collapsed in 03b2 formations) */}
            {radiantSubView === 'forms' && selectedMutant && activeMutantEval && (
              <aside className="hidden @[940px]:flex w-[320px] shrink-0 border-l border-border p-5 flex-col gap-4 overflow-y-auto bg-bg-canvas">
                <div className="flex items-start gap-3">
                  <span className="mp-medallion mp-medallion-lg">
                    <ItemIcon name={selectedMutant.name} size={26} />
                  </span>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <h3 className="text-[16px] font-semibold text-text-primary leading-snug">
                        {selectedMutant.name}
                      </h3>
                      {selectedMutant.isMaterial && (
                        <span className="mp-chip-gold px-1.5 py-0.5 rounded-full text-[10px] font-semibold">
                          稀有材质
                        </span>
                      )}
                    </div>
                    <p className="text-[12px] text-text-muted tabular-nums mt-0.5">
                      售价 {selectedMutant.price} 碎钱 · 种植 12 级解锁
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3 py-3 border-y border-border">
                  <div>
                    <div className="text-[11px] text-text-muted">诱变门槛</div>
                    <div className="text-[13px] font-semibold text-text-primary mt-0.5">
                      ≥{selectedMutant.tagThreshold} 株{' '}
                      {selectedMutant.colorTags.map((tg) => getColorTagDisplay(tg)).join('/')}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-text-muted">焕彩池占比</div>
                    <div className="text-[15px] font-semibold text-accent tabular-nums mt-0.5">
                      {(activeMutantEval.shareWhenRadiant * 100).toFixed(1)}%
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-text-muted">综合单次概率</div>
                    <div className="text-[15px] font-semibold text-text-primary tabular-nums mt-0.5">
                      {(activeMutantEval.overallProb * 100).toFixed(1)}%
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-text-muted">当前保底档位</div>
                    <div className="text-[13px] font-semibold text-text-primary tabular-nums mt-0.5">
                      连出 {pityCount} 普王 ({Math.round(radiantEval.radiantTriggerProb * 100)}%)
                    </div>
                  </div>
                </div>

                {activeColorTagInfo && (
                  <div className="space-y-3 border-l-2 border-accent/40 pl-3 text-[12px]">
                    <div>
                      <div className="font-semibold text-text-primary">可用树木 / 灌木</div>
                      <p className="text-text-secondary mt-0.5 leading-5">
                        {activeColorTagInfo.treesAndBushes.join('、') || '—'}
                      </p>
                    </div>
                    <div>
                      <div className="font-semibold text-text-primary">可用作物植株</div>
                      <p className="text-text-secondary mt-0.5 leading-5">
                        {activeColorTagInfo.crops.join('、') || '—'}
                      </p>
                    </div>
                    {activeColorTagInfo.flowerLinks.length > 0 && (
                      <div>
                        <div className="font-semibold text-text-primary mb-1">可用杂交花色</div>
                        <div className="flex flex-wrap gap-1.5">
                          {activeColorTagInfo.flowerLinks.slice(0, 6).map((fl) => (
                            <button
                              key={`${fl.family}:${fl.color}`}
                              type="button"
                              onClick={() => onJumpToFlower?.(fl.family, fl.color)}
                              className="h-6 px-2 rounded-[6px] border border-border bg-bg-elevated hover:border-accent text-[11px] inline-flex items-center gap-1 text-text-primary"
                            >
                              <ItemIcon name={getFlowerZhDisplayName(fl.family, fl.color)} size={14} />
                              <span>{getFlowerDisplayName(fl.family, fl.color)}</span>
                              {onJumpToFlower && <ArrowUpRight className="w-3 h-3 text-accent" />}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                <div className="mt-auto pt-2 flex flex-col gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      applyOptimalSurroundingForMutant(selectedMutantIdx);
                      setRadiantSubView('formations');
                    }}
                    className="mp-btn mp-btn-primary w-full"
                  >
                    <Wand2 className="w-4 h-4" />
                    <span>套用此色诱变阵</span>
                  </button>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => toggleOwnedFruit(selectedMutant.fruitId)}
                      className={clsx(
                        'mp-btn mp-btn-sm w-full',
                        ownedFruits.has(selectedMutant.fruitId) && '!border-success/50 !text-success',
                      )}
                    >
                      <Check className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">
                        {ownedFruits.has(selectedMutant.fruitId) ? '已收录图鉴' : '标记已收录'}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setTab('fertilizer')}
                      className="mp-btn mp-btn-sm w-full"
                    >
                      <span>去配肥</span>
                    </button>
                  </div>
                </div>
              </aside>
            )}
          </div>
        )}

        {/* Tab 2: Artideck 03c Fertilizer N-P-K (52px param bar + 2-column split) */}
        {tab === 'fertilizer' && (
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
            <div className="min-h-[52px] shrink-0 px-5 py-2 border-b border-border bg-bg-canvas flex flex-wrap items-center gap-3">
              <div className="mp-segmented">
                {FERTILIZER_TYPES.map((ft) => (
                  <button
                    key={ft.id}
                    type="button"
                    onClick={() => setTargetFertilizer(ft.id)}
                    className={clsx('mp-seg-item', targetFertilizer === ft.id && 'active')}
                  >
                    <ItemIcon name={ft.zhName} size={16} />
                    <span>{isZh ? ft.zhName : ft.enName}</span>
                  </button>
                ))}
              </div>
              <div className="inline-flex items-center gap-1.5 text-[12px] text-text-secondary">
                <span className="whitespace-nowrap">目标档位</span>
                <SelectDropdown
                  align="start"
                  value={String(effectiveTargetBags)}
                  ariaLabel="目标档位"
                  className="min-w-[205px]"
                  triggerClassName="!h-8 text-[12px] tabular-nums"
                  minMenuWidth={230}
                  onChange={(val) => setTargetBags(Number(val))}
                  options={fertilizerTiers.map((tier) => ({
                    value: String(tier.bags),
                    label: `${tier.bags} 袋（需 ${tier.scoreBar} 分 · ${formatDuration(tier.minutes, isZh)}）`,
                  }))}
                />
              </div>
              <button
                type="button"
                onClick={() => setBlendInputs([])}
                disabled={blendInputs.length === 0}
                className="mp-btn mp-btn-sm ml-auto"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>清空原料</span>
              </button>
            </div>

            <div className="flex-1 min-h-0 flex overflow-hidden">
              <section className="flex-1 min-w-0 p-5 overflow-y-auto space-y-5 bg-bg-canvas">
                {/* 4 borderless KPIs */}
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 pb-4 border-b border-border">
                  <div>
                    <div className="text-[11px] text-text-muted">预计产出</div>
                    <div className="text-[20px] font-semibold text-text-primary tabular-nums mt-0.5">
                      {blendEval.outputBags} <span className="text-xs font-normal text-text-secondary">袋</span>
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-text-muted">发酵耗时</div>
                    <div className="text-[20px] font-semibold text-text-primary tabular-nums mt-0.5">
                      {formatDuration(blendEval.fermentMinutes, isZh)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-text-muted">数量分 / 溢出</div>
                    <div className="text-[20px] font-semibold text-text-primary tabular-nums mt-0.5">
                      {blendEval.totalScore}
                      <span className="text-xs font-normal text-text-muted ml-1">
                        {blendEval.overflowScore > 0 ? `(溢 ${blendEval.overflowScore})` : '(零浪费)'}
                      </span>
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-text-muted">N-P-K 触发</div>
                    <div className="text-[15px] font-semibold text-accent mt-1">
                      {blendEval.triggeredBonus === 'SUPERIOR'
                        ? '精品提质 +2000'
                        : blendEval.triggeredBonus === 'FASTER'
                          ? '速生促根 +2000'
                          : '无定向加成'}
                    </div>
                  </div>
                </div>

                {/* N-P-K threshold bars (03c horizontal row layout with threshold ticks) */}
                <div className="space-y-2 pb-3 border-b border-border">
                  {(
                    [
                      ['氮 N（提质≥8）', blendEval.totalN, 8, 20],
                      ['磷 P（速生≥6）', blendEval.totalP, 6, 15],
                      ['钾 K（通用≥2）', blendEval.totalK, 2, 10],
                    ] as const
                  ).map(([label, val, threshold, scaleMax]) => {
                    const hit = val >= threshold;
                    const pct = Math.min(100, Math.round((val / scaleMax) * 100));
                    const tickPct = Math.round((threshold / scaleMax) * 100);
                    return (
                      <div key={label} className="grid grid-cols-[112px_1fr_76px] items-center gap-3 text-[12.5px]">
                        <span className="text-text-secondary truncate">{label}</span>
                        <div className="relative h-1.5 rounded-full bg-bg-panel border border-border">
                          <div
                            className={clsx('h-full rounded-full transition-all', hit ? 'bg-success' : 'bg-accent')}
                            style={{ width: `${pct}%` }}
                          />
                          <span
                            className="absolute -top-[3px] -bottom-[3px] w-[2px] bg-text-secondary/80 rounded-full"
                            style={{ left: `${tickPct}%` }}
                          />
                        </div>
                        <span
                          className={clsx(
                            'text-right tabular-nums font-medium',
                            hit ? 'text-text-primary' : 'text-text-secondary',
                          )}
                        >
                          {val.toFixed(1)} / {threshold}
                        </span>
                      </div>
                    );
                  })}
                </div>

                <div className="flex flex-wrap items-center gap-x-5 gap-y-2 py-1 text-[12.5px] tabular-nums">
                  {FERTILIZER_TYPES.map((ft) => {
                    const isBonus = blendEval.triggeredBonus === ft.id;
                    return (
                      <span key={ft.id} className="inline-flex items-center gap-1.5">
                        <span
                          className={clsx(
                            'w-2 h-2 rounded-full shrink-0',
                            isBonus ? 'bg-success' : 'bg-border-strong',
                          )}
                        />
                        <ItemIcon name={ft.zhName} size={18} />
                        <span className={isBonus ? 'font-semibold text-text-primary' : 'text-text-secondary'}>
                          {ft.zhName}
                        </span>
                        <strong className={isBonus ? 'text-text-primary font-semibold' : 'text-text-secondary font-medium'}>
                          {((blendEval.probabilities[ft.id] ?? 0) * 100).toFixed(1)}%
                        </strong>
                        {isBonus && (
                          <span className="text-[11px] text-text-muted">已触发 +2000 权重</span>
                        )}
                      </span>
                    );
                  })}
                </div>

                {/* Compact materials table with icons + 普通/特优 dual stepper columns (03c) */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-[14px] font-semibold text-text-primary">
                      自选背包原料（普通品质基准）
                    </h3>
                    <span className="text-[11.5px] text-text-muted">普通 = 0 星 · 特优 = 紫色品质</span>
                  </div>
                  <table className="mp-table mp-table-compact">
                    <thead>
                      <tr>
                        <th>原料品类</th>
                        <th className="r hidden sm:table-cell w-10">N</th>
                        <th className="r hidden sm:table-cell w-10">P</th>
                        <th className="r hidden sm:table-cell w-10">K</th>
                        <th className="r hidden sm:table-cell w-12">分/份</th>
                        <th className="r w-24">普通</th>
                        <th className="r w-24">特优</th>
                      </tr>
                    </thead>
                    <tbody>
                      {FERTILIZER_MATERIALS.map((mat) => {
                        const qtyNormal =
                          blendInputs.find((it) => it.materialId === mat.id && it.rank === 0)
                            ?.count ?? 0;
                        const qtySuperior =
                          blendInputs.find((it) => it.materialId === mat.id && it.rank === 2)
                            ?.count ?? 0;
                        const iconName = FERTILIZER_MATERIAL_ICONS[mat.id];
                        return (
                          <tr key={mat.id}>
                            <td>
                              <div className="inline-flex items-center gap-2 min-w-0">
                                {iconName ? (
                                  <ItemIcon
                                    name={iconName}
                                    size={18}
                                    fallback={
                                      <Package className="w-4 h-4 text-text-muted opacity-65 shrink-0" />
                                    }
                                  />
                                ) : (
                                  <Package className="w-4 h-4 text-text-muted opacity-65 shrink-0" />
                                )}
                                <span
                                  className="font-medium text-text-primary truncate"
                                  title={isZh ? mat.examplesZh : mat.examplesEn}
                                >
                                  {isZh ? mat.zhName : mat.enName}
                                </span>
                              </div>
                            </td>
                            <td className="r tabular-nums text-[12.5px] text-text-secondary hidden sm:table-cell">
                              {mat.nByRank[0]}
                            </td>
                            <td className="r tabular-nums text-[12.5px] text-text-secondary hidden sm:table-cell">
                              {mat.pByRank[0]}
                            </td>
                            <td className="r tabular-nums text-[12.5px] text-text-secondary hidden sm:table-cell">
                              {mat.kByRank[0]}
                            </td>
                            <td className="r tabular-nums text-[12.5px] text-text-primary font-medium hidden sm:table-cell">
                              {mat.scoreByRank[0]}
                            </td>
                            <td className="r">
                              <span className="inline-flex items-center h-[26px] rounded-[6px] border border-border-strong bg-bg-elevated overflow-hidden">
                                <button
                                  type="button"
                                  disabled={qtyNormal <= 0}
                                  aria-label={`减少普通${mat.zhName}`}
                                  onClick={() => updateBlendMaterial(mat.id, 0, -1)}
                                  className="w-6 h-full inline-flex items-center justify-center text-text-secondary hover:bg-bg-hover disabled:opacity-40"
                                >
                                  <Minus className="w-3 h-3" />
                                </button>
                                <span className="w-7 text-center text-[12px] font-semibold tabular-nums border-x border-border">
                                  {qtyNormal}
                                </span>
                                <button
                                  type="button"
                                  aria-label={`增加普通${mat.zhName}`}
                                  onClick={() => updateBlendMaterial(mat.id, 0, 1)}
                                  className="w-6 h-full inline-flex items-center justify-center text-text-secondary hover:bg-bg-hover"
                                >
                                  <Plus className="w-3 h-3" />
                                </button>
                              </span>
                            </td>
                            <td className="r">
                              <span className="inline-flex items-center h-[26px] rounded-[6px] border border-border-strong bg-bg-elevated overflow-hidden">
                                <button
                                  type="button"
                                  disabled={qtySuperior <= 0}
                                  aria-label={`减少特优${mat.zhName}`}
                                  onClick={() => updateBlendMaterial(mat.id, 2, -1)}
                                  className="w-6 h-full inline-flex items-center justify-center text-text-secondary hover:bg-bg-hover disabled:opacity-40"
                                >
                                  <Minus className="w-3 h-3" />
                                </button>
                                <span className="w-7 text-center text-[12px] font-semibold tabular-nums border-x border-border">
                                  {qtySuperior}
                                </span>
                                <button
                                  type="button"
                                  aria-label={`增加特优${mat.zhName}`}
                                  onClick={() => updateBlendMaterial(mat.id, 2, 1)}
                                  className="w-6 h-full inline-flex items-center justify-center text-text-secondary hover:bg-bg-hover"
                                >
                                  <Plus className="w-3 h-3" />
                                </button>
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </section>

              {/* Right 340px / 280px recommended combos */}
              <aside className="w-[340px] max-lg:w-[272px] shrink-0 border-l border-border p-5 overflow-y-auto space-y-4 bg-bg-canvas">
                <div className="text-[14px] font-semibold text-text-primary">
                  零浪费推荐配肥方案
                </div>
                <div className="divide-y divide-border">
                  {recommendedCombos.map((combo) => (
                    <div key={combo.id} className="py-3 first:pt-0 space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-[13px] font-semibold text-text-primary">
                            {isZh ? combo.titleZh : combo.titleEn}
                          </div>
                          <p className="text-[11.5px] text-text-muted mt-0.5 leading-4">
                            {isZh ? combo.noteZh : combo.noteEn}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => setBlendInputs(combo.items.map((it) => ({ ...it })))}
                          className="mp-btn mp-btn-sm !h-7 !px-2.5 !text-[11.5px] shrink-0"
                        >
                          套用
                        </button>
                      </div>
                      <div className="text-[11.5px] text-text-secondary tabular-nums">
                        产出 {combo.evalResult.outputBags} 袋 · N{combo.evalResult.totalN} / P
                        {combo.evalResult.totalP} / K{combo.evalResult.totalK}
                      </div>
                    </div>
                  ))}
                </div>
                <div className="rounded-[10px] border border-border bg-bg-panel p-3 text-[12px] text-text-secondary leading-5">
                  <strong className="text-text-primary block mb-1">避坑提示</strong>
                  {isZh
                    ? FERTILIZER_TYPES.find((f) => f.id === targetFertilizer)?.pitfallZh
                    : FERTILIZER_TYPES.find((f) => f.id === targetFertilizer)?.pitfallEn}
                </div>
              </aside>
            </div>
          </div>
        )}

        {/* Tab 3: Artideck 03d Market (3-column split: 196px 14-crop list + 312px inputs + fluid result hero & batch table) */}
        {tab === 'market' && (
          <div className="flex-1 min-h-0 flex overflow-hidden">
            <aside className="w-[196px] max-lg:w-[160px] shrink-0 border-r border-border p-3 overflow-y-auto space-y-0.5 bg-bg-canvas">
              <div className="px-2 py-1 text-[11px] font-semibold text-text-muted">
                菜市可售作物 ({marketCrops.length})
              </div>
              {marketCrops.map((crop) => {
                const active = crop.seedId === marketCrop.seedId;
                return (
                  <button
                    key={crop.seedId}
                    type="button"
                    onClick={() => setMarketSeedId(crop.seedId)}
                    className={clsx(
                      'w-full h-8 px-2 rounded-[6px] flex items-center justify-between gap-2 text-[13px] transition-colors',
                      active
                        ? 'bg-[var(--mp-selected-bg)] text-accent-hover dark:text-accent font-semibold'
                        : 'text-text-secondary hover:bg-bg-hover hover:text-text-primary',
                    )}
                  >
                    <span className="inline-flex items-center gap-2 min-w-0">
                      <ItemIcon name={crop.name} size={18} />
                      <span className="truncate">{crop.name}</span>
                    </span>
                    <span className="text-[11px] text-text-muted tabular-nums shrink-0">
                      {crop.basePrice}
                    </span>
                  </button>
                );
              })}
            </aside>

            <section className="w-[312px] max-lg:w-[268px] shrink-0 border-r border-border p-5 overflow-y-auto space-y-4 bg-bg-canvas">
              <div className="rounded-[8px] border border-border bg-bg-panel px-3 py-2 text-xs flex items-center justify-between">
                <span className="text-text-secondary inline-flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-accent" />
                  {marketWindow.label}
                </span>
                <span className="font-mono font-semibold text-text-primary tabular-nums">
                  {marketWindow.countdown}
                </span>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-text-secondary">计划出售数量</span>
                  <div className="inline-flex gap-1">
                    {[50, 100, 200].map((n) => (
                      <button
                        key={n}
                        type="button"
                        onClick={() => setMarketQty(n)}
                        className="h-6 px-2 rounded border border-border bg-bg-elevated text-[11px] tabular-nums hover:border-accent"
                      >
                        {n}
                      </button>
                    ))}
                  </div>
                </div>
                <input
                  type="number"
                  min={0}
                  max={999}
                  value={marketQty}
                  onChange={(e) => setMarketQty(Math.max(0, Number(e.target.value) || 0))}
                  className="mp-input w-full tabular-nums"
                />
              </div>

              <div className="space-y-1.5 text-xs">
                <div className="flex justify-between">
                  <span className="text-text-secondary">今日已用总限额</span>
                  <span className="font-semibold tabular-nums text-text-primary">
                    {dailyUsed} / {CROP_MARKET_CONSTANTS.dailyTotalLimit}
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={CROP_MARKET_CONSTANTS.dailyTotalLimit}
                  value={dailyUsed}
                  onChange={(e) => setDailyUsed(Number(e.target.value))}
                  className="w-full accent-accent"
                />
              </div>

              <div className="space-y-1.5 text-xs">
                <div className="flex justify-between">
                  <span className="text-text-secondary">本星收购价比例</span>
                  <span className="font-semibold tabular-nums text-text-primary">{ownPricePct}%</span>
                </div>
                <input
                  type="range"
                  min={50}
                  max={300}
                  value={ownPricePct}
                  onChange={(e) => setOwnPricePct(Number(e.target.value))}
                  className="w-full accent-accent"
                />
              </div>

              <div className="space-y-1.5 text-xs">
                <div className="flex justify-between">
                  <span className="text-text-secondary">好友星收购价比例</span>
                  <span className="font-semibold tabular-nums text-accent">{friendPricePct}%</span>
                </div>
                <input
                  type="range"
                  min={50}
                  max={300}
                  value={friendPricePct}
                  onChange={(e) => setFriendPricePct(Number(e.target.value))}
                  className="w-full accent-accent"
                />
              </div>

              <div className="space-y-2 pt-2 border-t border-border text-xs">
                <label className="flex items-center gap-2 text-text-secondary cursor-pointer">
                  <input
                    type="checkbox"
                    checked={isCurrentPeriod}
                    onChange={(e) => setIsCurrentPeriod(e.target.checked)}
                    className="accent-accent"
                  />
                  <span>当期菜市热门作物（非当期 5 折）</span>
                </label>
                <label className="flex items-center gap-2 text-text-secondary cursor-pointer">
                  <input
                    type="checkbox"
                    checked={useKingUnit}
                    onChange={(e) => setUseKingUnit(e.target.checked)}
                    className="accent-accent"
                  />
                  <span>按梦幻果王基价折算</span>
                </label>
              </div>
            </section>

            <section className="flex-1 min-w-0 p-5 overflow-y-auto space-y-5 bg-bg-canvas">
              <div className="pb-4 border-b border-border">
                <div className="text-[12px] text-text-muted">{marketCrop.name} · 预计总收益</div>
                <div className="mt-1 flex items-baseline gap-3 flex-wrap">
                  <span className="text-[28px] font-semibold text-text-primary tabular-nums leading-9">
                    {marketPlan.totalRevenue.toLocaleString('zh-CN')}
                  </span>
                  <span className="text-[13px] text-text-secondary">碎钱</span>
                  {marketPlan.friendExtraGain > 0 && (
                    <span className="text-[13px] font-semibold text-success tabular-nums">
                      比全卖本星多赚 +{marketPlan.friendExtraGain.toLocaleString('zh-CN')}
                    </span>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4 pb-4 border-b border-border">
                <div>
                  <div className="text-[11px] text-text-muted">本星单价</div>
                  <div className="text-[16px] font-semibold text-text-primary tabular-nums mt-0.5">
                    {marketPlan.ownUnitPrice} 碎钱
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-text-muted">好友星单价</div>
                  <div className="text-[16px] font-semibold text-accent tabular-nums mt-0.5">
                    {marketPlan.friendUnitPrice} 碎钱
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-text-muted">好友星分配</div>
                  <div className="text-[16px] font-semibold text-text-primary tabular-nums mt-0.5">
                    {marketPlan.sellFriendCount} 份
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-text-muted">本星分配 / 留仓</div>
                  <div className="text-[16px] font-semibold text-text-primary tabular-nums mt-0.5">
                    {marketPlan.sellOwnCount} / {marketPlan.remainingCount} 份
                  </div>
                </div>
              </div>

              <table className="mp-table">
                <thead>
                  <tr>
                    <th>出货渠道</th>
                    <th className="r">单价</th>
                    <th className="r">数量</th>
                    <th className="r">小计</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td className="font-medium">好友星 / 星空街市高价摊</td>
                    <td className="r tabular-nums">{marketPlan.friendUnitPrice}</td>
                    <td className="r tabular-nums">{marketPlan.sellFriendCount}</td>
                    <td className="r tabular-nums font-semibold text-accent">
                      {(marketPlan.friendUnitPrice * marketPlan.sellFriendCount).toLocaleString('zh-CN')}
                    </td>
                  </tr>
                  <tr>
                    <td className="font-medium">本星格连菜摊</td>
                    <td className="r tabular-nums">{marketPlan.ownUnitPrice}</td>
                    <td className="r tabular-nums">{marketPlan.sellOwnCount}</td>
                    <td className="r tabular-nums font-semibold">
                      {(marketPlan.ownUnitPrice * marketPlan.sellOwnCount).toLocaleString('zh-CN')}
                    </td>
                  </tr>
                  <tr>
                    <td className="text-text-muted">留仓待下期高价</td>
                    <td className="r text-text-muted">—</td>
                    <td className="r tabular-nums text-text-muted">{marketPlan.remainingCount}</td>
                    <td className="r text-text-muted">—</td>
                  </tr>
                </tbody>
              </table>

              <div
                className={clsx(
                  'rounded-[10px] border px-4 py-3 text-xs leading-5',
                  marketPlan.adviceTone === 'warning'
                    ? 'border-warning/35 bg-warning/10 text-warning'
                    : marketPlan.adviceTone === 'success'
                      ? 'border-success/35 bg-success/10 text-success'
                      : 'border-border bg-bg-panel text-text-secondary',
                )}
              >
                {isZh ? marketPlan.adviceZh : marketPlan.adviceEn}
              </div>
            </section>
          </div>
        )}

        {/* Tab 4: Artideck 03e (416px Lv.1-12 roadmap with unlock icons + 3-col 17-crop collection grid) */}
        {tab === 'progress' && (
          <div className="flex-1 min-h-0 flex overflow-hidden">
            <aside className="w-[416px] max-lg:w-[308px] shrink-0 border-r border-border px-5 py-4 overflow-y-auto space-y-2.5 bg-bg-canvas">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-[15px] font-semibold text-text-primary">
                  种植能力 1~12 级路线
                </h2>
                <span className="text-[12px] text-text-muted tabular-nums">
                  当前 Lv.{plantingLevel} / 12
                </span>
              </div>
              <div className="divide-y divide-border">
                {PLANTING_LEVELS.map((lv) => {
                  const state =
                    lv.level < plantingLevel
                      ? 'done'
                      : lv.level === plantingLevel
                        ? 'cur'
                        : 'next';
                  const unlockIcons = PLANTING_LEVEL_ICONS[lv.level] ?? [];
                  const reqText = (isZh ? lv.requirements : lv.enRequirements)
                    .map((r) => r.replace(/^累计收获作物\s*/, '收获 ').replace(/^收获(奇异|丰硕)作物\s*/, '$1 '))
                    .join(' + ');
                  const unlockText = (isZh ? lv.unlocks : lv.enUnlocks)
                    .map((u) => u.replace(/^单次堆肥上限\s*/, '上限 ').replace(/^解锁/, ''))
                    .join(' · ');
                  return (
                    <button
                      key={lv.level}
                      type="button"
                      onClick={() => setMeta((prev) => ({ ...prev, plantingLevel: lv.level }))}
                      className={clsx(
                        'w-full min-h-[46px] px-2.5 py-1.5 text-left flex items-center gap-2.5 rounded-[6px] transition-colors',
                        state === 'cur'
                          ? 'mp-row-selected'
                          : state === 'done'
                            ? 'text-text-muted hover:bg-bg-hover'
                            : 'hover:bg-bg-hover',
                      )}
                    >
                      <span className="w-10 text-[13px] font-semibold tabular-nums shrink-0">
                        Lv.{lv.level}
                      </span>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between gap-2 min-w-0">
                          <span className="text-[13px] truncate">{reqText}</span>
                          {unlockIcons.length > 0 && (
                            <span
                              className={clsx(
                                'inline-flex items-center gap-0.5 shrink-0',
                                state === 'done' && 'opacity-80',
                              )}
                            >
                              {unlockIcons.map((iconName) => (
                                <ItemIcon key={iconName} name={iconName} size={17} />
                              ))}
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-text-muted truncate mt-0.5" title={unlockText}>
                          {unlockText}
                        </div>
                      </div>
                      <span className="w-8 text-right shrink-0 text-[11.5px]">
                        {state === 'done' ? (
                          <Check className="w-4 h-4 text-success inline" />
                        ) : state === 'cur' ? (
                          <span className="text-accent font-semibold">当前</span>
                        ) : null}
                      </span>
                    </button>
                  );
                })}
              </div>
            </aside>

            <section className="flex-1 min-w-0 px-5 py-4 overflow-y-auto space-y-3 bg-bg-canvas">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="text-[13px] text-text-secondary tabular-nums">
                  <strong className="text-text-primary">
                    全农作物图鉴 {ownedFruits.size} / {totalFruitsCount}（{ownedPct}%）
                  </strong>{' '}
                  · 焕彩果王 {ownedRadiantCount} / {totalRadiantCount}
                </div>
                <div className="mp-segmented">
                  {(
                    [
                      ['all', `全部 ${CROP_CATALOG.length}`],
                      ['incomplete', '未集齐'],
                      ['radiant', '焕彩'],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setProgressFilter(id)}
                      className={clsx('mp-seg-item', progressFilter === id && 'active')}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-2">
                {CROP_CATALOG.filter((crop) => {
                  const ownedCount = crop.fruits.filter((f) => ownedFruits.has(f.id)).length;
                  const radOwned = crop.mutants.filter((m) => ownedFruits.has(m.fruitId)).length;
                  if (progressFilter === 'incomplete') return ownedCount < crop.fruits.length;
                  if (progressFilter === 'radiant') return radOwned < crop.mutants.length;
                  return true;
                }).map((crop) => {
                  const ownedCount = crop.fruits.filter((f) => ownedFruits.has(f.id)).length;
                  const radOwned = crop.mutants.filter((m) => ownedFruits.has(m.fruitId)).length;
                  const baseFruits = crop.fruits.slice(0, 5);
                  const shortTags = ['瘦', '普', '奇', '丰', '王'];
                  return (
                    <div
                      key={crop.seedId}
                      className={clsx(
                        'rounded-[8px] border p-2.5 flex flex-col gap-2 transition-colors',
                        ownedCount > 0
                          ? 'border-border bg-bg-elevated'
                          : 'border-border/60 bg-bg-panel opacity-80',
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedSeedId(crop.seedId);
                            setTab('radiant');
                          }}
                          className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-text-primary hover:text-accent truncate"
                        >
                          <ItemIcon name={crop.name} size={20} />
                          <span className="truncate">{crop.name}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            toggleWholeCropOwned(crop.seedId, ownedCount < crop.fruits.length)
                          }
                          className="text-[11px] text-text-muted hover:text-accent tabular-nums shrink-0"
                        >
                          {ownedCount}/{crop.fruits.length}
                        </button>
                      </div>
                      <div className="flex items-center gap-1">
                        {baseFruits.map((f, idx) => {
                          const on = ownedFruits.has(f.id);
                          return (
                            <button
                              key={f.id}
                              type="button"
                              title={f.name}
                              onClick={() => toggleOwnedFruit(f.id)}
                              className={clsx(
                                'w-5 h-5 rounded-[4px] border text-[10px] inline-flex items-center justify-center transition-colors',
                                on
                                  ? 'border-accent bg-[var(--mp-accent-soft)] text-accent font-semibold'
                                  : 'border-border-strong bg-bg-canvas text-text-muted',
                              )}
                            >
                              {shortTags[idx] ?? '·'}
                            </button>
                          );
                        })}
                        <span className="ml-auto text-[11px] text-text-muted tabular-nums">
                          焕 {radOwned}/{crop.mutants.length}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          </div>
        )}
      </div>
    );
  }

  const content = (
    <>
      {saveFailed && (
        <p role="alert" className="shrink-0 border-b border-warning/30 bg-warning/10 px-6 py-2 text-sm text-warning">
          {t('common.workbenchSaveFailed')}
        </p>
      )}
      {/* 顶部标题栏 + 页签切换 */}
      <div
        className={clsx(
          'shrink-0 flex flex-wrap items-center justify-between gap-3 border-b border-border bg-bg-secondary',
          isPage ? 'px-5 sm:px-7 py-3.5' : 'px-6 py-4',
        )}
      >
        <div className="flex items-center gap-3 min-w-0">
          {!isPage && (
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-accent/15 text-accent shrink-0 border border-accent/25">
              <Sprout className="h-6 w-6" />
            </div>
          )}
          <div className="min-w-0">
            <h2
              className={clsx(
                'tracking-tight text-text-primary',
                isPage ? 'text-[16px] font-semibold' : 'text-lg font-bold',
              )}
            >
              {t('cropWorkbench.title')}
            </h2>
            <p className="mt-0.5 text-xs text-text-secondary truncate">
              {t('cropWorkbench.subtitle')}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2.5">
          <div className="flex flex-wrap items-center gap-1 rounded-xl border border-border/80 bg-bg-tertiary/70 p-1">
            {(
              [
                { id: 'radiant', label: t('cropWorkbench.tabRadiant'), icon: Sparkles },
                { id: 'fertilizer', label: t('cropWorkbench.tabFertilizer'), icon: FlaskConical },
                { id: 'market', label: t('cropWorkbench.tabMarket'), icon: Store },
                {
                  id: 'progress',
                  label: t('cropWorkbench.tabProgress'),
                  badge: `${ownedFruits.size}/${totalFruitsCount}`,
                  icon: Award,
                },
              ] as const
            ).map((item) => {
              const Icon = item.icon;
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id)}
                  className={clsx(
                    'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs sm:text-[13px] font-semibold transition-all',
                    active
                      ? isPage
                        ? 'bg-bg-primary text-text-primary shadow-xs'
                        : 'bg-accent text-on-accent shadow-xs'
                      : 'text-text-secondary hover:bg-bg-hover hover:text-text-primary',
                  )}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span>{item.label}</span>
                  {'badge' in item && (
                    <span
                      className={clsx(
                        'rounded-full px-1.5 py-0.5 text-[11px] font-semibold tabular-nums',
                        active
                          ? isPage
                            ? 'bg-accent/12 text-accent'
                            : 'bg-current/15 text-on-accent'
                          : 'bg-bg-primary text-text-secondary',
                      )}
                    >
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
          {!isPage && (
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-transparent p-2 text-text-muted hover:border-border hover:bg-bg-hover hover:text-text-primary transition-colors"
              aria-label={t('cropWorkbench.closeAria')}
            >
              <X className="h-5 w-5" />
            </button>
          )}
        </div>
      </div>

      {/* 主体内容区 */}
      <div
        className={clsx(
          'flex-1 min-h-0 overflow-y-auto space-y-5',
          isPage ? 'px-5 sm:px-7 py-5' : 'p-6',
        )}
      >
          {/* ── Tab 1: 农作物阵型 & 68 种焕彩果王诱变 ── */}
          {tab === 'radiant' && (
            <div className="space-y-5">
              {/* 17 种作物选择器 */}
              <div className="rounded-2xl border border-border bg-bg-primary p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-text-primary">
                    {t('cropWorkbench.selectCropTitle')}
                  </span>
                  <span className="text-xs text-text-secondary">
                    {t('cropWorkbench.cropSummaryMeta', {
                      name: selectedCrop.name,
                      cycle: selectedCrop.singleDay
                        ? t('cropWorkbench.singleDayCrop')
                        : t('cropWorkbench.multiDayCrop', { rounds: selectedCrop.rounds }),
                      base: selectedCrop.basePrice,
                      king: selectedCrop.kingPrice,
                      material: selectedCrop.materialPrice,
                    })}
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {CROP_CATALOG.map((crop) => {
                    const active = crop.seedId === selectedCrop.seedId;
                    const rOwned = crop.mutants.filter((m) => ownedFruits.has(m.fruitId)).length;
                    return (
                      <button
                        key={crop.seedId}
                        type="button"
                        onClick={() => {
                          setSelectedSeedId(crop.seedId);
                          setSelectedMutantIdx(0);
                        }}
                        className={clsx(
                          'inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition-all',
                          active
                            ? 'border-accent bg-accent text-on-accent shadow-xs'
                            : 'border-border bg-bg-secondary text-text-primary hover:border-accent/45 hover:bg-bg-hover',
                        )}
                      >
                        <ItemIcon name={crop.name} size={18} />
                        <span>{crop.name}</span>
                        <span
                          className={clsx(
                            'rounded px-1 py-0.5 text-[10px] font-medium',
                            active
                              ? 'bg-current/15 text-on-accent'
                              : crop.singleDay
                                ? 'bg-success/15 text-success'
                                : 'bg-bg-tertiary text-text-secondary',
                          )}
                        >
                          {crop.singleDay ? t('cropWorkbench.tag1Day') : t('cropWorkbench.tagMulti')}
                        </span>
                        {rOwned > 0 && (
                          <span
                            className={clsx(
                              'text-[10px] font-mono',
                              active ? 'text-on-accent/90' : 'text-accent',
                            )}
                          >
                            {rOwned}/4
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
                {/* 左侧：4 种焕彩果王诱变计算 + 保底计数 + 经典阵型图解 */}
                <div className="lg:col-span-7 space-y-4">
                  {/* 保底计数器 */}
                  <div className="rounded-2xl border border-border bg-bg-primary p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h3 className="text-sm font-semibold text-text-primary">
                          {t('cropWorkbench.pityTitle')}
                        </h3>
                        <p className="mt-0.5 text-xs text-text-secondary">
                          {t('cropWorkbench.pityDesc')}
                        </p>
                      </div>
                      <span className="rounded-xl bg-accent/15 px-3 py-1 text-sm font-bold text-accent tabular-nums">
                        {t('cropWorkbench.nextRadiantChance', {
                          pct: Math.round(radiantEval.radiantTriggerProb * 100),
                        })}
                      </span>
                    </div>
                    <div className="grid grid-cols-5 gap-1.5">
                      {RADIANT_PITY_TABLE.map((row) => {
                        const active = pityCount === row.commonCount;
                        return (
                          <button
                            key={row.commonCount}
                            type="button"
                            onClick={() =>
                              setMeta((prev) => ({ ...prev, pityCount: row.commonCount }))
                            }
                            className={clsx(
                              'rounded-xl border px-2 py-2 text-center transition-all',
                              active
                                ? 'border-accent bg-accent text-on-accent shadow-xs'
                                : 'border-border bg-bg-secondary text-text-secondary hover:border-accent/45 hover:text-text-primary',
                            )}
                          >
                            <div className="text-[11px] font-medium">
                              {t('cropWorkbench.pityStreak', { count: row.commonCount })}
                            </div>
                            <div className="mt-0.5 text-sm font-bold tabular-nums">
                              {row.radiantPct}%
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* 4 种焕彩果王诱变卡片 */}
                  <div className="rounded-2xl border border-border bg-bg-primary p-4 space-y-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-sm font-semibold text-text-primary">
                        {t('cropWorkbench.radiantVariantsTitle', { name: selectedCrop.name })}
                      </h3>
                      <span className="text-xs text-text-secondary">
                        {t('cropWorkbench.clickVariantHint')}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      {radiantEval.entries.map((entry, idx) => {
                        const isSelected = idx === selectedMutantIdx;
                        const isOwned = ownedFruits.has(entry.mutant.fruitId);
                        return (
                          <div
                            key={entry.mutant.fruitId}
                            onClick={() => setSelectedMutantIdx(idx)}
                            className={clsx(
                              'cursor-pointer rounded-xl border p-3.5 space-y-2.5 transition-all',
                              isSelected
                                ? 'border-accent bg-accent/10 ring-1 ring-accent/35'
                                : 'border-border bg-bg-secondary/75 hover:border-accent/45',
                            )}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <ItemIcon name={entry.mutant.name} size={20} />
                                  <span className="text-sm font-bold text-text-primary">
                                    {entry.mutant.name}
                                  </span>
                                  {entry.mutant.isMaterial && (
                                    <span className="rounded bg-warning/20 px-1.5 py-0.5 text-[10px] font-bold text-warning">
                                      {t('cropWorkbench.rareMaterialTag')}
                                    </span>
                                  )}
                                  {isOwned && <Check className="h-3.5 w-3.5 text-success" />}
                                </div>
                                <p className="mt-0.5 text-xs text-text-secondary tabular-nums">
                                  {t('cropWorkbench.sellPriceLabel', { price: entry.mutant.price })}
                                </p>
                              </div>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  applyOptimalSurroundingForMutant(idx);
                                }}
                                className="shrink-0 rounded-lg border border-accent/40 bg-accent/12 px-2 py-1 text-[11px] font-semibold text-accent hover:bg-accent/20"
                              >
                                {t('cropWorkbench.simulateInduce')}
                              </button>
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5 text-xs">
                              <span className="text-text-secondary">
                                {t('cropWorkbench.needAround', {
                                  count: entry.mutant.tagThreshold,
                                })}
                              </span>
                              {entry.mutant.colorTags.map((tag) => {
                                const info = getColorTagInfo(tag);
                                return (
                                  <span
                                    key={tag}
                                    className="rounded-full px-2 py-0.5 text-[11px] font-semibold"
                                    style={{ backgroundColor: info.bg, color: info.fg }}
                                  >
                                    {getColorTagDisplay(tag)}
                                  </span>
                                );
                              })}
                              <span
                                className={clsx(
                                  'ml-auto rounded px-1.5 py-0.5 text-[11px] font-semibold tabular-nums',
                                  entry.boosted
                                    ? 'bg-success/15 text-success'
                                    : 'bg-bg-tertiary text-text-muted',
                                )}
                              >
                                {entry.matchedCount}/{entry.mutant.tagThreshold}{' '}
                                {entry.boosted
                                  ? t('cropWorkbench.boostActive')
                                  : t('cropWorkbench.boostInactive')}
                              </span>
                            </div>

                            <div className="space-y-1">
                              <div className="flex items-center justify-between text-[11px] tabular-nums">
                                <span className="text-text-secondary">
                                  {t('cropWorkbench.radiantShareLabel')}
                                </span>
                                <span className="font-mono font-bold text-accent">
                                  {(entry.shareWhenRadiant * 100).toFixed(1)}%
                                  <span className="ml-1.5 font-normal text-text-muted">
                                    ({t('cropWorkbench.overallShort')}{' '}
                                    {(entry.overallProb * 100).toFixed(1)}%)
                                  </span>
                                </span>
                              </div>
                              <div className="h-2 w-full overflow-hidden rounded-full bg-bg-tertiary">
                                <div
                                  className={clsx(
                                    'h-full rounded-full transition-all',
                                    entry.boosted ? 'bg-success' : 'bg-accent',
                                  )}
                                  style={{ width: `${Math.min(100, entry.shareWhenRadiant * 100)}%` }}
                                />
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    {/* 九宫格周围 1 格颜色植株手动模拟器 */}
                    <div className="rounded-xl border border-border/75 bg-bg-secondary/65 p-3 space-y-2">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-text-primary">
                          {t('cropWorkbench.surroundingSimTitle')}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setSurroundingTags({
                              变异红: 0,
                              变异黄: 0,
                              变异绿: 0,
                              变异青: 0,
                              变异蓝: 0,
                              变异紫: 0,
                            })
                          }
                          className="text-text-secondary hover:text-accent"
                        >
                          {t('cropWorkbench.resetZero')}
                        </button>
                      </div>
                      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                        {MUTANT_COLOR_TAGS.map((tagInfo) => {
                          const cnt = surroundingTags[tagInfo.tag] ?? 0;
                          return (
                            <div
                              key={tagInfo.tag}
                              className="flex items-center justify-between gap-1.5 rounded-lg border border-border bg-bg-primary px-2 py-1.5"
                            >
                              <span
                                className="rounded-full px-2 py-0.5 text-[11px] font-semibold"
                                style={{ backgroundColor: tagInfo.bg, color: tagInfo.fg }}
                              >
                                {getColorTagDisplay(tagInfo.tag)}
                              </span>
                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setSurroundingTags((prev) => ({
                                      ...prev,
                                      [tagInfo.tag]: Math.max(0, (prev[tagInfo.tag] ?? 0) - 1),
                                    }))
                                  }
                                  className="rounded border border-border bg-bg-secondary p-0.5 text-text-secondary hover:text-text-primary"
                                >
                                  <Minus className="h-3 w-3" />
                                </button>
                                <span className="w-5 text-center font-mono text-xs font-bold tabular-nums">
                                  {cnt}
                                </span>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setSurroundingTags((prev) => ({
                                      ...prev,
                                      [tagInfo.tag]: Math.min(8, (prev[tagInfo.tag] ?? 0) + 1),
                                    }))
                                  }
                                  className="rounded border border-border bg-bg-secondary p-0.5 text-text-secondary hover:text-text-primary"
                                >
                                  <Plus className="h-3 w-3" />
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                </div>

                {/* 右侧：诱变植株速查（可跳转花朵杂交） + 4 种标准种植阵型图解 */}
                <div className="lg:col-span-5 space-y-4">
                  {/* 目标焕彩所需颜色标签的真实植株列表 + 一键跳转花朵杂交工作台 */}
                  {selectedMutant && (
                    <div className="rounded-2xl border border-border bg-bg-primary p-4 space-y-3.5">
                      <div className="flex items-center gap-2">
                        <Flower2 className="h-4.5 w-4.5 text-accent" />
                        <h3 className="text-sm font-semibold text-text-primary">
                          {t('cropWorkbench.inducePlantsTitle', { name: selectedMutant.name })}
                        </h3>
                      </div>

                      {selectedMutant.colorTags.map((tag) => {
                        const info = getColorTagInfo(tag);
                        return (
                          <div
                            key={tag}
                            className="rounded-xl border border-border/80 bg-bg-secondary/75 p-3 space-y-2.5"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span
                                className="rounded-full px-2.5 py-0.5 text-xs font-semibold"
                                style={{ backgroundColor: info.bg, color: info.fg }}
                              >
                                {getColorTagDisplay(tag)}
                              </span>
                              <span className="text-[11px] text-text-secondary">
                                {t('cropWorkbench.needCountAroundKing', {
                                  count: selectedMutant.tagThreshold,
                                })}
                              </span>
                            </div>

                            {info.flowerLinks.length > 0 && (
                              <div className="space-y-1.5">
                                <p className="text-[11px] font-semibold text-text-secondary">
                                  {t('cropWorkbench.tagFlowersJumpHint')}
                                </p>
                                <div className="flex flex-wrap gap-1.5">
                                  {info.flowerLinks.map((link) => (
                                    <button
                                      key={`${link.family}-${link.color}`}
                                      type="button"
                                      onClick={() => onJumpToFlower?.(link.family, link.color)}
                                      className="inline-flex items-center gap-1.5 rounded-lg border border-accent/35 bg-accent/10 px-2 py-1 text-xs font-medium text-accent hover:bg-accent/20 transition-colors"
                                    >
                                      <ItemIcon
                                        name={getFlowerZhDisplayName(link.family, link.color)}
                                        size={15}
                                      />
                                      <span>{getFlowerDisplayName(link.family, link.color)}</span>
                                      <ArrowUpRight className="h-3 w-3" />
                                    </button>
                                  ))}
                                </div>
                              </div>
                            )}

                            {info.treesAndBushes.length > 0 && (
                              <p className="text-xs text-text-secondary leading-relaxed">
                                <span className="font-semibold text-text-primary">
                                  {t('cropWorkbench.tagTreesLabel')}：
                                </span>
                                {info.treesAndBushes.slice(0, 6).join('、')}
                              </p>
                            )}

                            {info.crops.length > 0 && (
                              <p className="text-xs text-text-secondary leading-relaxed">
                                <span className="font-semibold text-text-primary">
                                  {t('cropWorkbench.tagCropsLabel')}：
                                </span>
                                {info.crops.slice(0, 6).join('、')}
                              </p>
                            )}

                            {info.treesAndBushes.length === 0 && info.crops.length === 0 && (
                              <p className="text-xs text-warning">
                                {t('cropWorkbench.flowersOnlyTagWarning')}
                              </p>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* 4 种农作物标准摆法示意图 */}
                  <div className="rounded-2xl border border-border bg-bg-primary p-4 space-y-3">
                    <div className="flex items-center gap-2">
                      <Grid3X3 className="h-4 w-4 text-accent" />
                      <h3 className="text-sm font-semibold text-text-primary">
                        {t('cropWorkbench.formationsTitle')}
                      </h3>
                    </div>

                    <div className="grid grid-cols-2 gap-1.5">
                      {(
                        [
                          { id: 'giant', label: t('cropWorkbench.formGiant') },
                          { id: 'alien', label: t('cropWorkbench.formAlien') },
                          { id: 'king', label: t('cropWorkbench.formKing') },
                          { id: 'radiant', label: t('cropWorkbench.formRadiant') },
                        ] as const
                      ).map((f) => (
                        <button
                          key={f.id}
                          type="button"
                          onClick={() => setFormationId(f.id)}
                          className={clsx(
                            'rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors',
                            formationId === f.id
                              ? 'border-accent bg-accent text-on-accent'
                              : 'border-border bg-bg-secondary text-text-secondary hover:text-text-primary',
                          )}
                        >
                          {f.label}
                        </button>
                      ))}
                    </div>

                    {/* 示意图网格 */}
                    {(() => {
                      const primaryTag = selectedMutant?.colorTags[0] ?? '变异红';
                      const tagMeta = getColorTagInfo(primaryTag);
                      const cells =
                        formationId === 'giant'
                          ? [
                              'A', 'A', 'A',
                              'A', 'A*', 'A',
                              'A', 'A', 'A',
                            ]
                          : formationId === 'alien'
                            ? [
                                'B', 'A', 'B',
                                'A', 'B', 'A',
                                'B', 'A', 'B',
                              ]
                            : formationId === 'king'
                              ? [
                                  '丰硕', '奇异', '留空',
                                  '待冲', '待冲', '留空',
                                  '丰硕', '奇异', '留空',
                                ]
                              : [
                                  'C', 'C', 'C',
                                  'C', '王', '丰',
                                  'C', '奇', 'C',
                                ];

                      return (
                        <div className="space-y-2.5">
                          <div className="mx-auto grid max-w-[230px] grid-cols-3 gap-1.5">
                            {cells.map((label, i) => {
                              const isColor = label === 'C';
                              const isKing = label === '王' || label === '待冲' || label === 'A*';
                              const isAlt = label === 'B' || label === '奇异' || label === '奇';
                              const isEmpty = label === '留空';
                              return (
                                <div
                                  key={i}
                                  className={clsx(
                                    'aspect-square rounded-lg border flex items-center justify-center text-xs font-bold text-center px-1',
                                    isEmpty
                                      ? 'border-dashed border-border bg-bg-secondary/50 text-text-muted'
                                      : isKing
                                        ? 'border-accent bg-accent/20 text-accent'
                                        : isAlt
                                          ? 'border-warning/45 bg-warning/15 text-warning'
                                          : !isColor
                                            ? 'border-success/40 bg-success/15 text-success'
                                            : 'border-black/15',
                                  )}
                                  style={
                                    isColor
                                      ? { backgroundColor: tagMeta.bg, color: tagMeta.fg }
                                      : undefined
                                  }
                                >
                                  {isColor
                                    ? getColorTagDisplay(primaryTag).replace('变异', '')
                                    : label === 'A' || label === 'A*'
                                      ? selectedCrop.name.slice(0, 2)
                                      : label === 'B'
                                        ? t('cropWorkbench.otherCropShort')
                                        : label}
                                </div>
                              );
                            })}
                          </div>
                          <p className="text-xs text-text-secondary leading-relaxed">
                            {formationId === 'giant' && t('cropWorkbench.formGiantDesc')}
                            {formationId === 'alien' && t('cropWorkbench.formAlienDesc')}
                            {formationId === 'king' && t('cropWorkbench.formKingDesc')}
                            {formationId === 'radiant' &&
                              t('cropWorkbench.formRadiantDesc', {
                                count: selectedMutant?.tagThreshold ?? 2,
                                tag: getColorTagDisplay(primaryTag),
                              })}
                          </p>
                        </div>
                      );
                    })()}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* ── Tab 2: 肥料桶 N-P-K 配肥计算器 ── */}
          {tab === 'fertilizer' && (
            <div className="space-y-5">
              {/* 顶部控制条：种植等级 + 目标肥料 + 目标档位 */}
              <div className="rounded-2xl border border-border bg-bg-primary p-4 flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-3 text-xs">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-text-primary">
                      {t('cropWorkbench.plantingLevelLabel')}
                    </span>
                    <SelectDropdown
                      align="start"
                      value={String(plantingLevel)}
                      ariaLabel={t('cropWorkbench.plantingLevelLabel')}
                      className="min-w-[160px]"
                      triggerClassName="!h-8 text-xs font-semibold tabular-nums"
                      minMenuWidth={180}
                      onChange={(val) =>
                        setMeta((prev) => ({ ...prev, plantingLevel: Number(val) }))
                      }
                      options={PLANTING_LEVELS.map((lv) => ({
                        value: String(lv.level),
                        label: `Lv.${lv.level} (${t('cropWorkbench.maxBagsCap', { bags: lv.maxFertilizerBags })})`,
                      }))}
                    />
                  </div>

                  <div className="flex items-center gap-1.5">
                    <span className="font-semibold text-text-primary">
                      {t('cropWorkbench.targetFertLabel')}
                    </span>
                    {FERTILIZER_TYPES.map((ft) => (
                      <button
                        key={ft.id}
                        type="button"
                        onClick={() => setTargetFertilizer(ft.id)}
                        className={clsx(
                          'inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors',
                          targetFertilizer === ft.id
                            ? 'border-accent bg-accent text-on-accent'
                            : 'border-border bg-bg-secondary text-text-secondary hover:text-text-primary',
                        )}
                      >
                        <ItemIcon name={ft.zhName} size={16} />
                        <span>{isZh ? ft.zhName : ft.enName}</span>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex items-center gap-2 text-xs">
                  <span className="font-semibold text-text-secondary">
                    {t('cropWorkbench.targetTierLabel')}
                  </span>
                  <SelectDropdown
                    align="start"
                    value={String(effectiveTargetBags)}
                    ariaLabel={t('cropWorkbench.targetTierLabel')}
                    className="min-w-[205px]"
                    triggerClassName="!h-8 text-xs font-semibold tabular-nums"
                    minMenuWidth={230}
                    onChange={(val) => setTargetBags(Number(val))}
                    options={fertilizerTiers
                      .filter((tr) => tr.bags >= 10)
                      .map((tr) => ({
                        value: String(tr.bags),
                        label: t('cropWorkbench.tierOption', {
                          bags: tr.bags,
                          score: tr.scoreBar,
                          time: formatDuration(tr.minutes, isZh),
                        }),
                      }))}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
                {/* 左侧：N-P-K 实时仪表盘 + 自选背包原料 */}
                <div className="lg:col-span-7 space-y-4">
                  {/* 仪表盘 */}
                  <div className="rounded-2xl border border-border bg-bg-primary p-4 space-y-4">
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                      <div className="rounded-xl border border-border/70 bg-bg-secondary/75 px-3 py-2.5">
                        <p className="text-[11px] text-text-secondary">
                          {t('cropWorkbench.outputBagsLabel')}
                        </p>
                        <p className="mt-0.5 text-xl font-bold text-accent tabular-nums">
                          {t('cropWorkbench.bagsCount', { count: blendEval.outputBags })}
                        </p>
                      </div>
                      <div className="rounded-xl border border-border/70 bg-bg-secondary/75 px-3 py-2.5">
                        <p className="text-[11px] text-text-secondary">
                          {t('cropWorkbench.fermentTimeLabel')}
                        </p>
                        <p className="mt-0.5 text-base font-bold text-text-primary tabular-nums">
                          {formatDuration(blendEval.fermentMinutes, isZh)}
                        </p>
                      </div>
                      <div className="rounded-xl border border-border/70 bg-bg-secondary/75 px-3 py-2.5">
                        <p className="text-[11px] text-text-secondary">
                          {t('cropWorkbench.totalScoreLabel')}
                        </p>
                        <p className="mt-0.5 text-xl font-bold text-text-primary tabular-nums">
                          {blendEval.totalScore}
                        </p>
                      </div>
                      <div className="rounded-xl border border-border/70 bg-bg-secondary/75 px-3 py-2.5">
                        <p className="text-[11px] text-text-secondary">
                          {t('cropWorkbench.overflowLabel')}
                        </p>
                        <p
                          className={clsx(
                            'mt-0.5 text-xl font-bold tabular-nums',
                            blendEval.overflowScore > 0 ? 'text-warning' : 'text-success',
                          )}
                        >
                          {blendEval.overflowScore}
                        </p>
                      </div>
                    </div>

                    {/* N / P / K 进度条 */}
                    <div className="grid grid-cols-3 gap-2.5">
                      {[
                        {
                          key: 'N',
                          label: t('cropWorkbench.npkN'),
                          value: blendEval.totalN,
                          threshold: 8,
                          hit: blendEval.totalN >= 8,
                        },
                        {
                          key: 'P',
                          label: t('cropWorkbench.npkP'),
                          value: blendEval.totalP,
                          threshold: 6,
                          hit: blendEval.totalP >= 6,
                        },
                        {
                          key: 'K',
                          label: t('cropWorkbench.npkK'),
                          value: blendEval.totalK,
                          threshold: 2,
                          hit: blendEval.totalK >= 2,
                        },
                      ].map((bar) => (
                        <div
                          key={bar.key}
                          className={clsx(
                            'rounded-xl border px-3 py-2 space-y-1',
                            bar.hit
                              ? 'border-success/45 bg-success/10'
                              : 'border-border bg-bg-secondary/70',
                          )}
                        >
                          <div className="flex items-center justify-between text-xs tabular-nums">
                            <span className="font-semibold text-text-primary">{bar.label}</span>
                            <span
                              className={clsx(
                                'font-mono font-bold',
                                bar.hit ? 'text-success' : 'text-text-secondary',
                              )}
                            >
                              {bar.value} / {bar.threshold}
                            </span>
                          </div>
                          <div className="h-2 w-full overflow-hidden rounded-full bg-bg-tertiary">
                            <div
                              className={clsx(
                                'h-full rounded-full transition-all',
                                bar.hit ? 'bg-success' : 'bg-accent/70',
                              )}
                              style={{
                                width: `${Math.min(100, (bar.value / bar.threshold) * 100)}%`,
                              }}
                            />
                          </div>
                        </div>
                      ))}
                    </div>

                    {/* 3 种肥料概率分布 */}
                    <div className="space-y-2">
                      {FERTILIZER_TYPES.map((ft) => {
                        const pct = blendEval.probabilities[ft.id] * 100;
                        const boosted = blendEval.triggeredBonus === ft.id;
                        return (
                          <div key={ft.id} className="flex items-center gap-2.5 text-xs">
                            <span className="inline-flex w-28 shrink-0 items-center gap-1.5 font-semibold text-text-primary truncate">
                              <ItemIcon name={ft.zhName} size={16} />
                              <span className="truncate">{isZh ? ft.zhName : ft.enName}</span>
                            </span>
                            <div className="h-3.5 flex-1 overflow-hidden rounded-md bg-bg-tertiary">
                              <div
                                className={clsx(
                                  'h-full rounded-md transition-all',
                                  boosted ? 'bg-success' : 'bg-accent',
                                )}
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                            <span className="w-16 shrink-0 text-right font-mono font-bold tabular-nums text-text-primary">
                              {pct.toFixed(1)}%
                            </span>
                            {boosted && (
                              <span className="shrink-0 rounded bg-success/15 px-1.5 py-0.5 text-[10px] font-bold text-success">
                                +20%
                              </span>
                            )}
                          </div>
                        );
                      })}
                    </div>

                    {blendEval.nextTier && blendEval.overflowScore > 0 && (
                      <div className="flex items-start gap-2 rounded-xl border border-warning/35 bg-warning/10 px-3 py-2 text-xs text-warning">
                        <Info className="h-4 w-4 mt-0.5 shrink-0" />
                        <span>
                          {t('cropWorkbench.overflowTip', {
                            overflow: blendEval.overflowScore,
                            need: blendEval.pointsToNextTier,
                            nextBags: blendEval.nextTier.bags,
                          })}
                        </span>
                      </div>
                    )}
                  </div>

                  {/* 自选投料列表 */}
                  <div className="rounded-2xl border border-border bg-bg-primary p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <h3 className="text-sm font-semibold text-text-primary">
                        {t('cropWorkbench.customInputTitle')}
                      </h3>
                      <button
                        type="button"
                        onClick={() => setBlendInputs([])}
                        className="inline-flex items-center gap-1 rounded-lg border border-border bg-bg-secondary px-2.5 py-1 text-xs text-text-secondary hover:text-error"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        {t('cropWorkbench.clearAll')}
                      </button>
                    </div>

                    <div className="space-y-2">
                      {FERTILIZER_MATERIALS.map((mat) => {
                        const rank0 =
                          blendInputs.find((i) => i.materialId === mat.id && i.rank === 0)?.count ??
                          0;
                        const rank1 =
                          blendInputs.find((i) => i.materialId === mat.id && i.rank === 1)?.count ??
                          0;
                        const hasAny = rank0 + rank1 > 0;
                        return (
                          <div
                            key={mat.id}
                            className={clsx(
                              'rounded-xl border px-3 py-2.5 flex flex-wrap items-center justify-between gap-2',
                              hasAny
                                ? 'border-accent/45 bg-accent/8'
                                : 'border-border/75 bg-bg-secondary/60',
                            )}
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <ItemIcon name={mat.zhName} size={16} />
                                <span className="text-xs font-semibold text-text-primary">
                                  {isZh ? mat.zhName : mat.enName}
                                </span>
                                <span className="text-[11px] font-mono text-text-muted">
                                  N:{mat.nByRank[0]} P:{mat.pByRank[0]} K:{mat.kByRank[0]} ·{' '}
                                  {t('cropWorkbench.scoreShort', { val: mat.scoreByRank[0] })}
                                </span>
                              </div>
                              <p className="text-[11px] text-text-secondary truncate">
                                {isZh ? mat.examplesZh : mat.examplesEn}
                              </p>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              {([0, 1] as const).map((rk) => {
                                const cnt = rk === 0 ? rank0 : rank1;
                                return (
                                  <div
                                    key={rk}
                                    className="inline-flex items-center gap-1 rounded-lg border border-border bg-bg-primary px-1.5 py-1 text-xs"
                                  >
                                    <span className="text-[10px] text-text-muted">
                                      {rankLabels[rk]}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => updateBlendMaterial(mat.id, rk, -1)}
                                      className="rounded p-0.5 text-text-secondary hover:bg-bg-hover"
                                    >
                                      <Minus className="h-3 w-3" />
                                    </button>
                                    <span className="w-5 text-center font-mono font-bold tabular-nums">
                                      {cnt}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => updateBlendMaterial(mat.id, rk, 1)}
                                      className="rounded p-0.5 text-text-secondary hover:bg-bg-hover"
                                    >
                                      <Plus className="h-3 w-3" />
                                    </button>
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {/* 右侧：一键低成本凑档推荐 + 肥料避坑速查 */}
                <div className="lg:col-span-5 space-y-4">
                  <div className="rounded-2xl border border-border bg-bg-primary p-4 space-y-3">
                    <div className="flex items-center gap-2">
                      <Wand2 className="h-4 w-4 text-accent" />
                      <h3 className="text-sm font-semibold text-text-primary">
                        {t('cropWorkbench.recommendedCombosTitle', { bags: effectiveTargetBags })}
                      </h3>
                    </div>

                    <div className="space-y-2.5">
                      {recommendedCombos.map((combo) => (
                        <div
                          key={combo.id}
                          className="rounded-xl border border-border bg-bg-secondary/75 p-3.5 space-y-2"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <h4 className="text-sm font-bold text-text-primary">
                                {isZh ? combo.titleZh : combo.titleEn}
                              </h4>
                              <p className="mt-0.5 text-xs text-text-secondary leading-relaxed">
                                {isZh ? combo.noteZh : combo.noteEn}
                              </p>
                            </div>
                            <button
                              type="button"
                              onClick={() => setBlendInputs(combo.items)}
                              className="shrink-0 rounded-lg border border-accent/45 bg-accent/12 px-2.5 py-1 text-xs font-semibold text-accent hover:bg-accent/20"
                            >
                              {t('cropWorkbench.applyCombo')}
                            </button>
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {combo.items.map((it, i) => {
                              const mat = FERTILIZER_MATERIALS.find((m) => m.id === it.materialId);
                              return (
                                <span
                                  key={i}
                                  className="rounded-lg border border-border bg-bg-primary px-2 py-0.5 text-xs font-medium text-text-primary"
                                >
                                  {mat ? (isZh ? mat.zhName : mat.enName) : it.materialId} (
                                  {rankLabels[it.rank]}) ×{it.count}
                                </span>
                              );
                            })}
                          </div>
                          <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono text-text-secondary tabular-nums">
                            <span>
                              N:{combo.evalResult.totalN} P:{combo.evalResult.totalP} K:
                              {combo.evalResult.totalK}
                            </span>
                            <span>·</span>
                            <span className="text-accent font-semibold">
                              {t('cropWorkbench.bagsCount', { count: combo.evalResult.outputBags })}
                            </span>
                            <span>·</span>
                            <span
                              className={
                                combo.evalResult.overflowScore === 0
                                  ? 'text-success font-semibold'
                                  : 'text-warning'
                              }
                            >
                              {t('cropWorkbench.overflowShort', {
                                val: combo.evalResult.overflowScore,
                              })}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* 3 种肥料规则与避坑 */}
                  <div className="rounded-2xl border border-border bg-bg-primary p-4 space-y-2.5">
                    <h3 className="text-sm font-semibold text-text-primary">
                      {t('cropWorkbench.fertPitfallsTitle')}
                    </h3>
                    {FERTILIZER_TYPES.map((ft) => (
                      <div
                        key={ft.id}
                        className="rounded-xl border border-border/75 bg-bg-secondary/65 p-3 space-y-1 text-xs"
                      >
                        <div className="flex items-center gap-1.5 font-bold text-text-primary">
                          <ItemIcon name={ft.zhName} size={16} />
                          <span>{isZh ? ft.zhName : ft.enName}</span>
                        </div>
                        <p className="text-text-secondary">
                          {isZh ? ft.condSummaryZh : ft.condSummaryEn}
                        </p>
                        <p className="text-success">{isZh ? ft.effectZh : ft.effectEn}</p>
                        <p className="text-warning flex items-start gap-1">
                          <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0" />
                          <span>{isZh ? ft.pitfallZh : ft.pitfallEn}</span>
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* ── Tab 3: 格连菜市行情与出货收益助手 ── */}
          {tab === 'market' && (
            <div className="space-y-5">
              {/* 顶部实时窗口倒计时与官方限额说明 */}
              <div className="rounded-2xl border border-border bg-bg-primary p-4 flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2.5">
                  <Clock className="h-5 w-5 text-accent" />
                  <span className="text-sm font-bold text-text-primary">
                    {t('cropWorkbench.marketWindowLabel')}：{marketWindow.label}
                  </span>
                  <span className="rounded-lg bg-accent/12 px-2.5 py-1 text-xs font-semibold text-accent tabular-nums">
                    {t('cropWorkbench.marketNextReset', {
                      next: marketWindow.nextLabel,
                      countdown: marketWindow.countdown,
                    })}
                  </span>
                </div>
                <span className="text-xs text-text-secondary">
                  {t('cropWorkbench.marketLimitsRule', {
                    daily: CROP_MARKET_CONSTANTS.dailyTotalLimit,
                    own: CROP_MARKET_CONSTANTS.ownPerCropLimit,
                    friend: CROP_MARKET_CONSTANTS.friendPerCropLimit,
                  })}
                </span>
              </div>

              <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
                {/* 左侧：输入报价与库存 */}
                <div className="lg:col-span-6 rounded-2xl border border-border bg-bg-primary p-5 space-y-4">
                  <div className="space-y-2">
                    <span className="text-xs font-semibold text-text-secondary">
                      {t('cropWorkbench.marketSelectCrop')}
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {marketCrops.map((crop) => (
                        <button
                          key={crop.seedId}
                          type="button"
                          onClick={() => setMarketSeedId(crop.seedId)}
                          className={clsx(
                            'inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition-colors',
                            crop.seedId === marketCrop.seedId
                              ? 'border-accent bg-accent text-on-accent'
                              : 'border-border bg-bg-secondary text-text-primary hover:border-accent/45',
                          )}
                        >
                          <ItemIcon name={crop.name} size={18} />
                          <span>{crop.name}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label className="text-xs font-semibold text-text-secondary">
                        {t('cropWorkbench.marketInventoryQty')}
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={500}
                        value={marketQty}
                        onChange={(e) => setMarketQty(Math.max(0, Number(e.target.value) || 0))}
                        className="w-full rounded-xl border border-border bg-bg-secondary px-3 py-2 text-sm font-mono font-bold text-text-primary"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs font-semibold text-text-secondary">
                        {t('cropWorkbench.marketDailyUsed')}
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={200}
                        value={dailyUsed}
                        onChange={(e) =>
                          setDailyUsed(Math.max(0, Math.min(200, Number(e.target.value) || 0)))
                        }
                        className="w-full rounded-xl border border-border bg-bg-secondary px-3 py-2 text-sm font-mono font-bold text-text-primary"
                      />
                    </div>
                  </div>

                  {/* 本星 & 好友/街市报价滑块 */}
                  <div className="space-y-3">
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-text-primary">
                          {t('cropWorkbench.ownPriceLabel')}
                        </span>
                        <span className="font-mono font-bold text-accent tabular-nums">
                          {ownPricePct}% ({marketPlan.ownUnitPrice} {t('cropWorkbench.coinUnit')})
                        </span>
                      </div>
                      <input
                        type="range"
                        min={100}
                        max={300}
                        step={5}
                        value={ownPricePct}
                        onChange={(e) => setOwnPricePct(Number(e.target.value))}
                        className="w-full accent-[var(--color-accent)] cursor-pointer"
                      />
                    </div>

                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-text-primary">
                          {t('cropWorkbench.friendPriceLabel')}
                        </span>
                        <span className="font-mono font-bold text-success tabular-nums">
                          {friendPricePct}% ({marketPlan.friendUnitPrice}{' '}
                          {t('cropWorkbench.coinUnit')})
                        </span>
                      </div>
                      <input
                        type="range"
                        min={100}
                        max={300}
                        step={5}
                        value={friendPricePct}
                        onChange={(e) => setFriendPricePct(Number(e.target.value))}
                        className="w-full accent-[var(--color-accent)] cursor-pointer"
                      />
                    </div>
                  </div>

                  {/* 当期收获 & 果实形态开关 */}
                  <div className="flex flex-wrap items-center gap-4 pt-2 border-t border-border/60 text-xs">
                    <label className="inline-flex items-center gap-2 font-medium text-text-primary cursor-pointer">
                      <input
                        type="checkbox"
                        checked={isCurrentPeriod}
                        onChange={(e) => setIsCurrentPeriod(e.target.checked)}
                        className="h-3.5 w-3.5 rounded accent-[var(--color-accent)]"
                      />
                      <span>{t('cropWorkbench.isCurrentPeriodLabel')}</span>
                    </label>
                    <label className="inline-flex items-center gap-2 font-medium text-text-primary cursor-pointer">
                      <input
                        type="checkbox"
                        checked={useKingUnit}
                        onChange={(e) => setUseKingUnit(e.target.checked)}
                        className="h-3.5 w-3.5 rounded accent-[var(--color-accent)]"
                      />
                      <span>{t('cropWorkbench.useKingPriceLabel')}</span>
                    </label>
                  </div>
                </div>

                {/* 右侧：收益方案与建议 */}
                <div className="lg:col-span-6 space-y-4">
                  <div
                    className={clsx(
                      'rounded-2xl border p-4 flex items-start gap-2.5 text-sm leading-relaxed',
                      marketPlan.adviceTone === 'success'
                        ? 'border-success/40 bg-success/10 text-success'
                        : marketPlan.adviceTone === 'warning'
                          ? 'border-warning/40 bg-warning/10 text-warning'
                          : 'border-accent/40 bg-accent/10 text-accent',
                    )}
                  >
                    <Coins className="h-5 w-5 mt-0.5 shrink-0" />
                    <span className="font-medium">
                      {isZh ? marketPlan.adviceZh : marketPlan.adviceEn}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div className="rounded-2xl border border-border bg-bg-primary p-4">
                      <p className="text-xs text-text-secondary">
                        {t('cropWorkbench.totalRevenueLabel')}
                      </p>
                      <p className="mt-1 text-2xl font-bold text-accent tabular-nums">
                        {marketPlan.totalRevenue.toLocaleString()}{' '}
                        <span className="text-xs font-medium text-text-secondary">
                          {t('cropWorkbench.coinUnit')}
                        </span>
                      </p>
                    </div>
                    <div className="rounded-2xl border border-border bg-bg-primary p-4">
                      <p className="text-xs text-text-secondary">
                        {t('cropWorkbench.friendGainLabel')}
                      </p>
                      <p className="mt-1 text-2xl font-bold text-success tabular-nums">
                        +{marketPlan.friendExtraGain.toLocaleString()}
                      </p>
                    </div>
                    <div className="rounded-2xl border border-border bg-bg-primary p-4">
                      <p className="text-xs text-text-secondary">
                        {t('cropWorkbench.dispatchSplitLabel')}
                      </p>
                      <p className="mt-1 text-base font-bold text-text-primary tabular-nums">
                        {t('cropWorkbench.dispatchSplitVal', {
                          own: marketPlan.sellOwnCount,
                          friend: marketPlan.sellFriendCount,
                        })}
                      </p>
                    </div>
                    <div className="rounded-2xl border border-border bg-bg-primary p-4">
                      <p className="text-xs text-text-secondary">
                        {t('cropWorkbench.remainingStockLabel')}
                      </p>
                      <p className="mt-1 text-base font-bold text-text-primary tabular-nums">
                        {marketPlan.remainingCount}
                      </p>
                    </div>
                  </div>

                  {!isCurrentPeriod && marketPlan.nonCurrentLoss > 0 && (
                    <div className="rounded-xl border border-error/35 bg-error/10 p-3 text-xs text-error flex items-start gap-2">
                      <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
                      <span>
                        {t('cropWorkbench.nonCurrentLossWarn', {
                          loss: marketPlan.nonCurrentLoss.toLocaleString(),
                        })}
                      </span>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* ── Tab 4: 153 种作物图鉴 & 种植 1~12 级成长路线 ── */}
          {tab === 'progress' && (
            <div className="space-y-5">
              {/* 总图鉴横幅 */}
              <div className="rounded-2xl border border-border bg-bg-primary p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="text-base font-bold text-text-primary">
                      {t('cropWorkbench.codexTitle')}
                    </h3>
                    <p className="mt-0.5 text-xs text-text-secondary">
                      {t('cropWorkbench.codexSub', {
                        radiantOwned: ownedRadiantCount,
                        radiantTotal: totalRadiantCount,
                      })}
                    </p>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="text-lg font-bold text-accent tabular-nums">
                      {ownedFruits.size} / {totalFruitsCount} ({ownedPct}%)
                    </span>
                    <button
                      type="button"
                      onClick={() => setOwnedFruits(new Set())}
                      className="rounded-lg border border-border bg-bg-secondary px-2.5 py-1 text-xs font-medium text-text-secondary hover:text-error"
                    >
                      {t('cropWorkbench.clearAll')}
                    </button>
                  </div>
                </div>
                <div className="h-2.5 w-full overflow-hidden rounded-full bg-bg-tertiary">
                  <div
                    className="h-full rounded-full bg-accent transition-all duration-300"
                    style={{ width: `${ownedPct}%` }}
                  />
                </div>
              </div>

              {/* 种植 1~12 级路线 */}
              <div className="rounded-2xl border border-border bg-bg-primary p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-bold text-text-primary">
                    {t('cropWorkbench.levelRoadmapTitle')}
                  </h3>
                  <span className="text-xs text-text-secondary">
                    {t('cropWorkbench.currentLevelHint', { lv: plantingLevel })}
                  </span>
                </div>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                  {PLANTING_LEVELS.map((lv) => {
                    const reached = plantingLevel >= lv.level;
                    const isCurrent = plantingLevel === lv.level;
                    return (
                      <button
                        key={lv.level}
                        type="button"
                        onClick={() => setMeta((prev) => ({ ...prev, plantingLevel: lv.level }))}
                        className={clsx(
                          'rounded-xl border p-3 text-left transition-all space-y-1.5',
                          isCurrent
                            ? 'border-accent bg-accent/12 ring-1 ring-accent/35'
                            : reached
                              ? 'border-success/35 bg-success/8'
                              : 'border-border bg-bg-secondary/65 hover:border-accent/40',
                        )}
                      >
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-bold text-text-primary">
                            Lv.{lv.level}
                          </span>
                          <span className="text-[11px] font-mono text-text-secondary">
                            {t('cropWorkbench.maxBagsCap', { bags: lv.maxFertilizerBags })}
                          </span>
                        </div>
                        <p className="text-[11px] text-warning font-medium">
                          {t('cropWorkbench.reqPrefix')}：
                          {(isZh ? lv.requirements : lv.enRequirements).join(' + ')}
                        </p>
                        <p className="text-[11px] text-text-secondary leading-relaxed">
                          {(isZh ? lv.unlocks : lv.enUnlocks).join(' · ')}
                        </p>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 17 种作物 × 9 形态勾选 */}
              <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
                {CROP_CATALOG.map((crop) => {
                  const cnt = crop.fruits.filter((f) => ownedFruits.has(f.id)).length;
                  const allOwned = cnt === crop.fruits.length;
                  return (
                    <div
                      key={crop.seedId}
                      className="rounded-2xl border border-border bg-bg-primary p-4 space-y-2.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <ItemIcon name={crop.name} size={20} />
                          <span className="text-sm font-bold text-text-primary">{crop.name}</span>
                          <span className="rounded-full bg-bg-tertiary px-2 py-0.5 text-xs font-mono text-text-secondary">
                            {cnt}/{crop.fruits.length}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => toggleWholeCropOwned(crop.seedId, !allOwned)}
                          className="text-xs font-semibold text-accent hover:underline"
                        >
                          {allOwned
                            ? t('cropWorkbench.unselectCrop')
                            : t('cropWorkbench.selectAllCrop')}
                        </button>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {crop.fruits.map((f, idx) => {
                          const checked = ownedFruits.has(f.id);
                          const isRadiant = idx >= 5;
                          return (
                            <button
                              key={f.id}
                              type="button"
                              onClick={() => toggleOwnedFruit(f.id)}
                              className={clsx(
                                'inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-xs transition-all',
                                checked
                                  ? 'border-success/55 bg-success/12 text-success font-semibold'
                                  : isRadiant
                                    ? 'border-accent/35 bg-accent/5 text-text-primary hover:border-accent/60'
                                    : 'border-border bg-bg-secondary text-text-secondary hover:text-text-primary',
                              )}
                            >
                              {checked && <Check className="h-3 w-3" />}
                              <ItemIcon name={f.name} size={14} />
                              <span>{f.name}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
      </div>
    </>
  );

  if (isPage) {
    return (
      <div
        className={clsx('flex h-full min-h-0 flex-col bg-bg-canvas', !open && 'hidden')}
        aria-hidden={!open || undefined}
      >
        {content}
      </div>
    );
  }

  return createPortal(
    <div
      className="fixed inset-x-0 bottom-0 top-[var(--mp-titlebar-height,0px)] z-[130] flex items-center justify-center bg-black/60 backdrop-blur-[3px] p-4 sm:p-6"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[90vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-border bg-bg-secondary shadow-2xl">
        {content}
      </div>
    </div>,
    document.body,
  );
}
