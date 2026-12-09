import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, Menu, X, ChevronRight, Search, Loader2 } from 'lucide-react';
import clsx from 'clsx';
import { toast } from 'sonner';
import { useIsMobile } from '@/hooks/useIsMobile';

import { useAppStore } from '@/stores/appStore';
import { initializeAllOptionValues } from '@/stores/helpers';
import { getInterfaceLangKey } from '@/i18n';
import type { CustomAccent } from '@/themes';
import type { InterfaceSettingSection, ProjectInterface, ResourceItem } from '@/types/interface';
import { resolveI18nText } from '@/services/contentResolver';
import { maaService } from '@/services/maaService';
import { isTauri } from '@/utils/paths';
import { DEFAULT_LOG_RETENTION_DAYS } from '@/utils/storagePolicy';
import { computeResourcePaths } from '@/utils/resourcePath';
import {
  isResourceDirty,
  releaseResourceSafely,
  useResourceDirty,
  verifyAndFinalizeResourceLoad,
} from '@/utils/resourceLoadGuard';
import { startGlobalCallbackListener, waitForResResult } from './connection';
import { ConfirmDialog } from './ConfirmDialog';
import { OptionEditor } from './OptionEditor';
import { SwitchButton } from './FormControls';
import { DialogFrame } from './ui/DialogFrame';
import { SelectDropdown } from './ui/SelectDropdown';
import {
  AppearanceSection,
  HotkeySection,
  GeneralSection,
  UpdateSection,
  DebugSection,
  AboutSection,
  CustomAccentModal,
  WebServerSection,
  AiAssistantSection,
} from './settings';
import { DEFAULT_HOTKEYS } from './settings/HotkeySection';

interface SettingsPageProps {
  onClose?: () => void;
}

type SettingsGroupId =
  | 'game-env'
  | 'behavior'
  | 'general'
  | 'hotkeys'
  | 'appearance'
  | 'advanced'
  | 'update'
  | 'about';

interface RenderSettingsSection extends InterfaceSettingSection {
  resolvedLabel: string;
  resolvedDescription?: string;
  resolvedIcon?: string;
}

function resolveSettingsText(
  text: string | undefined,
  fallback: string | undefined,
  translations: Record<string, string>,
): string {
  if (!text) return fallback || '';
  if (!text.startsWith('$')) return text;
  const key = text.slice(1);
  return translations[key] || key;
}

function mapLegacyTargetSection(target: string): SettingsGroupId {
  switch (target) {
    case 'game-env':
    case 'task-settings':
      return 'game-env';
    case 'behavior':
      return 'behavior';
    case 'general':
      return 'general';
    case 'hotkeys':
      return 'hotkeys';
    case 'appearance':
      return 'appearance';
    case 'advanced':
    case 'ai-assistant':
    case 'webserver':
    case 'debug':
      return 'advanced';
    case 'update':
      return 'update';
    case 'about':
      return 'about';
    default:
      return 'general';
  }
}

function TaskOptionRow({ optionKey }: { optionKey: string }) {
  return (
    <div className="py-2.5 border-b border-border last:border-b-0">
      <OptionEditor optionKey={optionKey} globalScope />
    </div>
  );
}

function ExtraTaskSettingsSection({
  section,
  projectInterface,
}: {
  section: RenderSettingsSection;
  projectInterface: ProjectInterface | null;
}) {
  const { t } = useTranslation();
  const availableOptionKeys = (section.option || []).filter((key) => !!projectInterface?.option?.[key]);
  if (availableOptionKeys.length === 0) return null;

  return (
    <div id={`section-${section.name}`} className="space-y-1">
      <h2 className="text-[15px] font-semibold text-text-primary pb-1">{section.resolvedLabel}</h2>
      {section.resolvedDescription && (
        <p className="text-xs text-text-muted pb-1">{section.resolvedDescription}</p>
      )}
      <div>
        {availableOptionKeys.length === 0 ? (
          <div className="text-sm text-text-muted py-2">{t('settings.taskSettingsEmpty')}</div>
        ) : (
          availableOptionKeys.map((optionKey) => (
            <TaskOptionRow key={optionKey} optionKey={optionKey} />
          ))
        )}
      </div>
    </div>
  );
}

export function SettingsPage({ onClose }: SettingsPageProps) {
  const { t } = useTranslation();
  const {
    setCurrentPage,
    projectInterface,
    customAccents,
    addCustomAccent,
    updateCustomAccent,
    removeCustomAccent,
    confirmBeforeDelete,
    interfaceTranslations,
    language,
    settingsTargetSection,
    setSettingsTargetSection,
    hdrCaptureMode,
    hdrBrightness,
    setHdrCaptureMode,
    setHdrBrightness,
    instances,
    activeInstanceId,
    basePath,
    selectedController,
    selectedResource,
    setSelectedResource,
    instanceResourceLoaded,
    setInstanceResourceLoaded,
    registerResBatch,
    registerResIdName,
    globalOptionValues,
    setGlobalOptionValue,
    hotkeys,
    setHotkeys,
    updateInfo,
    updateCheckLoading,
    downloadStatus,
    setShowOptionPreview,
    setConfirmBeforeDelete,
    setAutoClearLogsOnLaunch,
    setMinimizeToTray,
    setDevMode,
    setSaveDraw,
    setTcpCompatMode,
    setLogRetentionDays,
  } = useAppStore();
  const [isSwitchingResource, setIsSwitchingResource] = useState(false);

  // 自定义强调色编辑状态
  const [isAccentModalOpen, setIsAccentModalOpen] = useState(false);
  const [editingAccent, setEditingAccent] = useState<CustomAccent | null>(null);
  const [pendingDeleteAccentId, setPendingDeleteAccentId] = useState<string | null>(null);
  const [undoDeletedAccent, setUndoDeletedAccent] = useState<CustomAccent | null>(null);
  const undoTimerRef = useRef<number | null>(null);

  // 拾取关键词白名单/黑名单弹窗状态 (05h)
  const [pickupKeywordsOpen, setPickupKeywordsOpen] = useState(false);
  const [whitelistDraft, setWhitelistDraft] = useState('');
  const [blacklistDraft, setBlacklistDraft] = useState('');

  // 顶栏「检查更新」触发计数
  const [updateCheckTrigger, setUpdateCheckTrigger] = useState(0);

  const openCreateAccentModal = useCallback(() => {
    setEditingAccent(null);
    setIsAccentModalOpen(true);
  }, []);

  const openEditAccentModal = useCallback((accent: CustomAccent) => {
    setEditingAccent(accent);
    setIsAccentModalOpen(true);
  }, []);

  const handleCloseAccentModal = useCallback(() => {
    setIsAccentModalOpen(false);
    setEditingAccent(null);
  }, []);

  const handleSaveAccent = useCallback(
    (accent: CustomAccent) => {
      if (editingAccent) {
        updateCustomAccent(editingAccent.id, accent);
      } else {
        addCustomAccent(accent);
      }
    },
    [editingAccent, addCustomAccent, updateCustomAccent],
  );

  const performDeleteCustomAccent = useCallback(
    (id: string) => {
      const accent = customAccents.find((a) => a.id === id);
      if (!accent) return;

      if (undoTimerRef.current) {
        window.clearTimeout(undoTimerRef.current);
        undoTimerRef.current = null;
      }

      removeCustomAccent(id);
      setUndoDeletedAccent(accent);
      undoTimerRef.current = window.setTimeout(() => {
        setUndoDeletedAccent(null);
        undoTimerRef.current = null;
      }, 5000);
    },
    [customAccents, removeCustomAccent],
  );

  const handleDeleteAccent = useCallback(
    (id: string) => {
      if (confirmBeforeDelete) {
        setPendingDeleteAccentId(id);
      } else {
        performDeleteCustomAccent(id);
      }
    },
    [confirmBeforeDelete, performDeleteCustomAccent],
  );

  const handleUndoDeleteAccent = useCallback(() => {
    if (!undoDeletedAccent) return;
    if (undoTimerRef.current) {
      window.clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }
    addCustomAccent(undoDeletedAccent);
    setUndoDeletedAccent(null);
  }, [undoDeletedAccent, addCustomAccent]);

  useEffect(() => {
    return () => {
      if (undoTimerRef.current) window.clearTimeout(undoTimerRef.current);
    };
  }, []);

  const langKey = getInterfaceLangKey(language);
  const langMap = useMemo(
    () => interfaceTranslations[langKey] || {},
    [interfaceTranslations, langKey],
  );

  const settingsSections = useMemo<RenderSettingsSection[]>(() => {
    const sections = projectInterface?.setting || [];
    return sections.map((section) => ({
      ...section,
      resolvedLabel: resolveSettingsText(section.label, section.name, langMap),
      resolvedDescription: resolveSettingsText(section.description, undefined, langMap),
      resolvedIcon: section.icon,
    }));
  }, [projectInterface?.setting, langMap]);

  const runtimeSection = useMemo(
    () => settingsSections.find((s) => s.name === 'runtime_behavior'),
    [settingsSections],
  );
  const gameKeysSection = useMemo(
    () => settingsSections.find((s) => s.name === 'game_keys'),
    [settingsSections],
  );
  const pickupSection = useMemo(
    () => settingsSections.find((s) => s.name === 'pickup_assist'),
    [settingsSections],
  );
  const extraSections = useMemo(
    () =>
      settingsSections.filter(
        (s) => !['runtime_behavior', 'game_keys', 'pickup_assist'].includes(s.name),
      ),
    [settingsSections],
  );

  const hasUpdateSource = Boolean(projectInterface?.mirrorchyan_rid || projectInterface?.github);

  // Settings navigation groups (update & about separated)
  const navItems = useMemo<
    Array<{ id: SettingsGroupId; label: string; keywords: string; dot?: boolean }>
  >(() => {
    const items: Array<{ id: SettingsGroupId; label: string; keywords: string; dot?: boolean }> = [
      {
        id: 'game-env',
        label: t('settings.groups.gameEnv', '游戏环境'),
        keywords: '游戏 环境 启动 窗口 分辨率 后台 hdr 亮度 资源包 game window hdr resource',
      },
      {
        id: 'behavior',
        label: t('settings.groups.behavior', '任务行为'),
        keywords: '任务 行为 对话 互动 跳过 选项 拾取 白名单 黑名单 过滤 dialogue pickup',
      },
      {
        id: 'general',
        label: t('settings.general'),
        keywords: '通用 语言 启动 托盘 日志 推送 隐私 窗口 布局 general language webhook',
      },
      {
        id: 'hotkeys',
        label: t('settings.hotkeys'),
        keywords: '快捷键 热键 按键 停止 启动 侧键 hotkey shortcut',
      },
      {
        id: 'appearance',
        label: t('settings.appearance'),
        keywords: '外观 主题 浅色 深色 强调色 背景 壁纸 theme color accent',
      },
      {
        id: 'advanced',
        label: t('settings.groups.advanced', '高级'),
        keywords: '高级 ai mcp web 控制台 端口 局域网 调试 日志 缓存 清理 存储 webview2 debug storage',
      },
    ];
    if (hasUpdateSource) {
      items.push({
        id: 'update',
        label: t('settings.groups.update', '更新'),
        keywords: '更新 cdk mirror github token 代理 镜像 频道 版本 update proxy mirror',
        dot: Boolean(updateInfo?.hasUpdate),
      });
    }
    items.push({
      id: 'about',
      label: t('settings.groups.about', '关于'),
      keywords: '关于 版本 协议 许可证 群 开源 欢迎 about version license',
    });
    return items;
  }, [hasUpdateSource, t, updateInfo?.hasUpdate]);

  const [activeSection, setActiveSection] = useState<SettingsGroupId>('game-env');
  const [searchQuery, setSearchQuery] = useState('');
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const isMobile = useIsMobile();
  const [drawerOpen, setDrawerOpen] = useState(false);

  const filteredNavItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return navItems;
    return navItems.filter(
      (item) => item.label.toLowerCase().includes(q) || item.keywords.includes(q),
    );
  }, [navItems, searchQuery]);

  useEffect(() => {
    if (!isMobile) setDrawerOpen(false);
  }, [isMobile]);

  const scrollToSection = useCallback((sectionId: string) => {
    const element = document.getElementById(`section-${sectionId}`);
    if (element && scrollContainerRef.current) {
      const container = scrollContainerRef.current;
      const elementTop = element.offsetTop - container.offsetTop;
      container.scrollTo({
        top: elementTop - 16,
        behavior: 'smooth',
      });
    }
    setDrawerOpen(false);
  }, []);

  useEffect(() => {
    if (!settingsTargetSection) return;
    const rawTarget = settingsTargetSection;
    let mapped = mapLegacyTargetSection(rawTarget);
    if (mapped === 'update' && !hasUpdateSource) mapped = 'about';
    setSearchQuery('');
    setActiveSection(mapped);
    const raf = requestAnimationFrame(() => {
      if (isMobile) {
        scrollToSection(mapped);
      } else if (scrollContainerRef.current) {
        scrollContainerRef.current.scrollTop = 0;
      }
      setSettingsTargetSection(null);
    });
    return () => cancelAnimationFrame(raf);
  }, [settingsTargetSection, setSettingsTargetSection, scrollToSection, isMobile, hasUpdateSource]);

  useEffect(() => {
    if (!isMobile) return;
    const container = scrollContainerRef.current;
    if (!container) return;

    const handleScroll = () => {
      const sections = navItems
        .map((item) => ({
          id: item.id,
          element: document.getElementById(`section-${item.id}`),
        }))
        .filter((s) => s.element);

      const scrollTop = container.scrollTop;
      for (let i = sections.length - 1; i >= 0; i--) {
        const section = sections[i];
        if (section.element) {
          const sectionTop = section.element.offsetTop - container.offsetTop;
          if (scrollTop >= sectionTop - 100) {
            setActiveSection(section.id);
            break;
          }
        }
      }
    };

    container.addEventListener('scroll', handleScroll);
    return () => container.removeEventListener('scroll', handleScroll);
  }, [navItems, isMobile]);

  const showGroup = (id: SettingsGroupId) => {
    if (isMobile) return true;
    if (searchQuery.trim()) {
      return filteredNavItems.some((item) => item.id === id);
    }
    return activeSection === id;
  };

  // Active instance for default resource pack row (05a)
  const activeInstance = useMemo(
    () => instances.find((inst) => inst.id === activeInstanceId) ?? instances[0] ?? null,
    [instances, activeInstanceId],
  );
  const activeResourceDirty = useResourceDirty(activeInstance?.id ?? '');
  const resources = projectInterface?.resource || [];

  // Pickup switch & keywords helpers (05b & 05h)
  const readGlobalSwitch = (key: string, defaultVal: boolean): boolean => {
    const val = globalOptionValues[key];
    if (val?.type === 'switch') return val.value;
    return defaultVal;
  };
  const writeGlobalSwitch = (key: string, nextVal: boolean) => {
    setGlobalOptionValue(key, { type: 'switch', value: nextVal });
  };
  const readGlobalKeywords = (key: string): string => {
    const val = globalOptionValues[key];
    if (val?.type === 'input') return val.values?.keywords ?? '';
    return '';
  };
  const pickupWhitelist = readGlobalKeywords('AssistPickupWhitelist');
  const pickupBlacklist = readGlobalKeywords('AssistPickupBlacklist');
  const hasPickupSwitches = Boolean(
    projectInterface?.option?.AssistPickupAllowPick ||
      projectInterface?.option?.AssistPickupAllowHarvest ||
      projectInterface?.option?.AssistPickupAllowSnowball,
  );
  const hasPickupKeywords = Boolean(
    projectInterface?.option?.AssistPickupWhitelist ||
      projectInterface?.option?.AssistPickupBlacklist,
  );

  const openPickupKeywordsModal = () => {
    setWhitelistDraft(pickupWhitelist);
    setBlacklistDraft(pickupBlacklist);
    setPickupKeywordsOpen(true);
  };

  const savePickupKeywords = () => {
    if (projectInterface?.option?.AssistPickupWhitelist) {
      setGlobalOptionValue('AssistPickupWhitelist', {
        type: 'input',
        values: { keywords: whitelistDraft.trim() },
      });
    }
    if (projectInterface?.option?.AssistPickupBlacklist) {
      setGlobalOptionValue('AssistPickupBlacklist', {
        type: 'input',
        values: { keywords: blacklistDraft.trim() },
      });
    }
    setPickupKeywordsOpen(false);
    toast.success('已保存拾取关键词过滤规则');
  };

  const resetOptionKeysToDefaults = useCallback(
    (keys: string[] | undefined) => {
      if (!keys?.length || !projectInterface?.option) return;
      const defaults = initializeAllOptionValues(keys, projectInterface.option);
      for (const [k, v] of Object.entries(defaults)) {
        setGlobalOptionValue(k, v);
      }
    },
    [projectInterface?.option, setGlobalOptionValue],
  );

  const handleResourceChange = useCallback(
    async (resourceName: string) => {
      if (!activeInstance || !projectInterface) return;
      if (activeInstance.isRunning) {
        toast.error(t('resource.cannotSwitchWhileRunning'));
        return;
      }
      const nextRes: ResourceItem | undefined = projectInterface.resource.find(
        (r) => r.name === resourceName,
      );
      if (!nextRes) return;
      const currentCtrlName =
        selectedController[activeInstance.id] ||
        activeInstance.controllerName ||
        projectInterface.controller[0]?.name;
      if (
        nextRes.controller &&
        nextRes.controller.length > 0 &&
        currentCtrlName &&
        !nextRes.controller.includes(currentCtrlName)
      ) {
        toast.error(t('resource.incompatibleController', '当前控制器不支持该资源包'));
        return;
      }

      const wasLoaded = Boolean(instanceResourceLoaded[activeInstance.id]);
      if (isResourceDirty(activeInstance.id) || (wasLoaded && !isTauri())) {
        toast.error(
          t('resource.webuiHotSwitchUnsupported', 'Web 模式下暂不支持热切换已加载的资源包'),
        );
        return;
      }

      if (!wasLoaded) {
        setSelectedResource(activeInstance.id, nextRes.name);
        return;
      }

      // If this instance already has a resource loaded on the desktop backend, release it cleanly first
      const currentController = projectInterface.controller.find((c) => c.name === currentCtrlName);
      setIsSwitchingResource(true);
      try {
        await releaseResourceSafely(activeInstance.id, (id) => maaService.destroyResource(id));
        setInstanceResourceLoaded(activeInstance.id, false);
        setSelectedResource(activeInstance.id, nextRes.name);

        await maaService.createInstance(activeInstance.id).catch(() => {});
        await startGlobalCallbackListener();
        const resourcePaths = computeResourcePaths(nextRes, currentController, basePath);
        const resIds = await maaService.loadResource(activeInstance.id, resourcePaths);
        const displayName = resolveI18nText(nextRes.label, langMap) || nextRes.name;
        registerResBatch(resIds);
        resIds.forEach((id) => registerResIdName(id, displayName));
        const loadOutcome = await verifyAndFinalizeResourceLoad({
          instanceId: activeInstance.id,
          requestedPathCount: resourcePaths.length,
          resIds,
          waitForResult: (id) => waitForResResult(id),
          isDesktopRuntime: isTauri(),
          destroyResource: (id) => maaService.destroyResource(id),
        });
        if (!loadOutcome.ok) {
          setInstanceResourceLoaded(activeInstance.id, false);
          toast.error(t('resource.loadFailed'));
        } else {
          setInstanceResourceLoaded(activeInstance.id, true);
        }
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t('resource.switchFailed'));
      } finally {
        setIsSwitchingResource(false);
      }
    },
    [
      activeInstance,
      basePath,
      instanceResourceLoaded,
      langMap,
      projectInterface,
      registerResBatch,
      registerResIdName,
      selectedController,
      setInstanceResourceLoaded,
      setSelectedResource,
      t,
    ],
  );

  // Contextual header right action (05a–05g)
  const handleResetActivePage = () => {
    if (activeSection === 'hotkeys') {
      setHotkeys({
        ...hotkeys,
        startTasks: DEFAULT_HOTKEYS.startTasks,
        stopTasks: DEFAULT_HOTKEYS.stopTasks,
        toggleDialogue: DEFAULT_HOTKEYS.toggleDialogue,
      });
      toast.success(t('settings.resetHotkeysDone', '已重置全部快捷键为默认值'));
      return;
    }
    if (activeSection === 'game-env') {
      resetOptionKeysToDefaults(runtimeSection?.option);
      setHdrCaptureMode('auto');
      setHdrBrightness(100);
      toast.success(t('settings.resetGameEnvDone', '已恢复游戏环境默认设置'));
      return;
    }
    if (activeSection === 'behavior') {
      resetOptionKeysToDefaults(gameKeysSection?.option);
      resetOptionKeysToDefaults(pickupSection?.option);
      toast.success(t('settings.resetBehaviorDone', '已恢复任务行为默认设置'));
      return;
    }
    if (activeSection === 'general') {
      setShowOptionPreview(true);
      setConfirmBeforeDelete(false);
      setAutoClearLogsOnLaunch(true);
      setMinimizeToTray(false);
      toast.success(
        t('settings.resetGeneralTogglesDone', '已恢复通用开关默认设置（语言、自启与推送地址保持不变）'),
      );
      return;
    }
    if (activeSection === 'advanced') {
      setDevMode(false);
      setSaveDraw(false);
      setTcpCompatMode(false);
      setLogRetentionDays(DEFAULT_LOG_RETENTION_DAYS);
      toast.success(t('settings.resetAdvancedDone', '已恢复高级默认设置'));
    }
  };

  const isUpdateBusy = updateCheckLoading || downloadStatus === 'downloading';

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-bg-canvas">
      {/* Artideck 64px Page Header with contextual right action */}
      <header
        className={
          isMobile
            ? 'flex h-14 shrink-0 items-center justify-between gap-3 px-4 bg-bg-secondary border-b border-border'
            : 'mp-page-header'
        }
      >
        <div className="mp-page-header-left">
          {isMobile && (
            <>
              <button
                onClick={() => setDrawerOpen(true)}
                className="p-2 rounded-lg hover:bg-bg-hover transition-colors"
                title={t('settings.openNav')}
                aria-label={t('settings.openNav')}
              >
                <Menu className="w-5 h-5 text-text-secondary" />
              </button>
              <button
                onClick={onClose ?? (() => setCurrentPage('main'))}
                className="p-2 rounded-lg hover:bg-bg-hover transition-colors"
              >
                <ArrowLeft className="w-5 h-5 text-text-secondary" />
              </button>
            </>
          )}
          <h1 className="mp-page-title">{t('settings.title')}</h1>
        </div>

        {!isMobile && (
          <div className="mp-page-header-right">
            {!searchQuery.trim() && activeSection === 'hotkeys' ? (
              <button type="button" onClick={handleResetActivePage} className="mp-btn mp-btn-sm">
                {t('settings.resetAllHotkeys', '全部重置')}
              </button>
            ) : !searchQuery.trim() && activeSection === 'update' && hasUpdateSource ? (
              <button
                type="button"
                disabled={isUpdateBusy}
                onClick={() => {
                  if (!isUpdateBusy) setUpdateCheckTrigger((n) => n + 1);
                }}
                className="mp-btn mp-btn-sm"
              >
                {updateCheckLoading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>
                  {updateCheckLoading
                    ? t('mirrorChyan.checking')
                    : downloadStatus === 'downloading'
                      ? t('mirrorChyan.downloading')
                      : t('mirrorChyan.checkUpdate')}
                </span>
              </button>
            ) : !searchQuery.trim() &&
              activeSection !== 'appearance' &&
              activeSection !== 'update' &&
              activeSection !== 'about' ? (
              <button type="button" onClick={handleResetActivePage} className="mp-btn mp-btn-sm">
                {activeSection === 'general'
                  ? t('settings.resetGeneralToggles', '恢复开关默认')
                  : t('settings.resetPageDefault', '恢复本页默认')}
              </button>
            ) : null}
          </div>
        )}
      </header>

      {/* Main split: Artideck 204px / 164px iconless nav + single-section flat hairline form */}
      <div className="flex-1 min-h-0 flex overflow-hidden relative">
        {!isMobile && (
          <nav
            aria-label={t('settings.navLabel', '设置分组')}
            className="w-[204px] max-lg:w-[164px] flex-shrink-0 bg-bg-canvas border-r border-border p-3 flex flex-col gap-2.5 overflow-y-auto"
          >
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-text-muted absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t('settings.searchPlaceholder', '搜索设置项')}
                className="mp-input w-full !h-8 pl-8 pr-2.5 text-[12px]"
              />
            </div>

            <div className="flex flex-col gap-0.5">
              {filteredNavItems.map((item) => {
                const isActive = !searchQuery.trim() && activeSection === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setSearchQuery('');
                      setActiveSection(item.id);
                      if (scrollContainerRef.current) scrollContainerRef.current.scrollTop = 0;
                    }}
                    className={clsx(
                      'w-full h-[34px] flex items-center justify-between gap-2 px-3 rounded-[8px] text-[13px] transition-colors text-left',
                      isActive
                        ? 'bg-[var(--mp-selected-bg)] text-accent-hover dark:text-accent font-semibold'
                        : 'text-text-secondary font-medium hover:bg-bg-hover hover:text-text-primary',
                    )}
                  >
                    <span className="truncate">{item.label}</span>
                    {item.dot && <span className="w-1.5 h-1.5 rounded-full bg-accent shrink-0" />}
                  </button>
                );
              })}
              {filteredNavItems.length === 0 && (
                <p className="px-2.5 py-4 text-xs text-text-muted text-center">
                  {t('addTaskPanel.noResults')}
                </p>
              )}
            </div>
          </nav>
        )}

        {/* Mobile slide-over drawer */}
        {isMobile && (
          <>
            <div
              className={clsx(
                'absolute inset-0 z-40 bg-black/40 transition-opacity duration-200',
                drawerOpen ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none',
              )}
              onClick={() => setDrawerOpen(false)}
            />
            <nav
              className={clsx(
                'mxu-overlay-surface absolute left-0 top-0 bottom-0 z-50 w-48 bg-bg-secondary border-r border-border p-4 space-y-1',
                'transform transition-transform duration-200 ease-out',
                drawerOpen ? 'translate-x-0' : '-translate-x-full',
              )}
            >
              <div className="flex items-center justify-between mb-3">
                <span className="text-sm font-semibold text-text-primary">
                  {t('settings.title')}
                </span>
                <button
                  onClick={() => setDrawerOpen(false)}
                  className="p-1 rounded-lg hover:bg-bg-hover transition-colors"
                  title={t('settings.closeNav')}
                  aria-label={t('settings.closeNav')}
                >
                  <X className="w-4 h-4 text-text-secondary" />
                </button>
              </div>
              {navItems.map((item) => {
                const isActive = activeSection === item.id;
                return (
                  <button
                    key={item.id}
                    onClick={() => scrollToSection(item.id)}
                    className={clsx(
                      'w-full flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-sm font-medium transition-colors text-left',
                      isActive
                        ? 'bg-accent text-on-accent'
                        : 'text-text-secondary hover:bg-bg-hover hover:text-text-primary',
                    )}
                  >
                    <span className="truncate">{item.label}</span>
                    {item.dot && <span className="w-1.5 h-1.5 rounded-full bg-current shrink-0" />}
                  </button>
                );
              })}
            </nav>
          </>
        )}

        {/* Right content pane: Artideck flat hairline form */}
        <div className="flex-1 min-w-0 overflow-y-auto bg-bg-canvas" ref={scrollContainerRef}>
          <div
            className={clsx(
              'w-full space-y-7',
              isMobile ? 'p-5' : 'mp-settings-flat px-6 py-6 lg:px-10 lg:py-7',
            )}
          >
            {/* 05a: 游戏环境 */}
            {showGroup('game-env') && (
              <section id="section-game-env" className="space-y-6 scroll-mt-4">
                <div className="space-y-1">
                  <h2 className="text-[15px] font-semibold text-text-primary pb-1">
                    游戏启动与窗口运行
                  </h2>
                  {runtimeSection && runtimeSection.option && runtimeSection.option.length > 0 ? (
                    <div>
                      {runtimeSection.option
                        .filter((key) => !!projectInterface?.option?.[key])
                        .map((optionKey) => (
                          <TaskOptionRow key={optionKey} optionKey={optionKey} />
                        ))}
                    </div>
                  ) : (
                    <p className="text-xs text-text-muted py-2">
                      加载接口配置后，将在此展示游戏窗口比例与失焦运行策略。
                    </p>
                  )}
                </div>

                <div className="space-y-1">
                  <h2 className="text-[15px] font-semibold text-text-primary pb-1">
                    HDR 兼容与资源包
                  </h2>

                  {isTauri() && (
                    <>
                      <div className="mp-s-row">
                        <div className="min-w-0">
                          <div className="mp-s-label">{t('settings.hdrCapture')}</div>
                          <p className="mp-s-desc">{t('settings.hdrModeReconnectHint')}</p>
                        </div>
                        <div className="mp-s-ctrl">
                          <div className="mp-segmented">
                            {(
                              [
                                { value: 'auto', label: '自动识别' },
                                { value: 'force', label: '强制 HDR' },
                                { value: 'off', label: '关闭' },
                              ] as const
                            ).map((opt) => (
                              <button
                                key={opt.value}
                                type="button"
                                onClick={() => setHdrCaptureMode(opt.value)}
                                className={clsx(
                                  'mp-seg-item',
                                  hdrCaptureMode === opt.value && 'active',
                                )}
                              >
                                {opt.label}
                              </button>
                            ))}
                          </div>
                        </div>
                      </div>

                      <div
                        className={clsx('mp-s-row', hdrCaptureMode === 'off' && 'opacity-50')}
                      >
                        <div className="min-w-0">
                          <label htmlFor="hdr-brightness-slider" className="mp-s-label block">
                            {t('settings.hdrBrightness')}
                          </label>
                          <p className="mp-s-desc">{t('settings.hdrBrightnessHint')}</p>
                        </div>
                        <div className="mp-s-ctrl">
                          <input
                            id="hdr-brightness-slider"
                            type="range"
                            min={50}
                            max={150}
                            step={5}
                            value={hdrBrightness}
                            disabled={hdrCaptureMode === 'off'}
                            onChange={(e) => setHdrBrightness(Number(e.target.value))}
                            className="w-28 accent-accent cursor-pointer disabled:cursor-not-allowed"
                          />
                          <span className="w-10 text-right font-mono text-xs tabular-nums text-text-secondary">
                            {hdrBrightness}%
                          </span>
                          <button
                            type="button"
                            disabled={hdrCaptureMode === 'off' || hdrBrightness === 100}
                            onClick={() => setHdrBrightness(100)}
                            className="mp-btn mp-btn-sm"
                          >
                            {t('common.reset')}
                          </button>
                        </div>
                      </div>
                    </>
                  )}

                  {resources.length > 0 && activeInstance && (() => {
                    const currentCtrlName =
                      selectedController[activeInstance.id] ||
                      activeInstance.controllerName ||
                      projectInterface?.controller[0]?.name;
                    const currentResValue =
                      selectedResource[activeInstance.id] ||
                      activeInstance.resourceName ||
                      resources[0]?.name ||
                      '';
                    const webuiHotSwitchBlocked =
                      activeResourceDirty ||
                      (!isTauri() && Boolean(instanceResourceLoaded[activeInstance.id]));
                    return (
                      <div className="mp-s-row">
                        <div className="min-w-0">
                          <div className="mp-s-label">{t('settings.defaultResource', '默认资源包')}</div>
                          <p className="mp-s-desc">
                            {activeInstance.isRunning
                              ? t('resource.cannotSwitchWhileRunning')
                              : webuiHotSwitchBlocked
                                ? t(
                                    'resource.webuiHotSwitchUnsupported',
                                    'Web 模式下暂不支持热切换已加载的资源包',
                                  )
                                : t('settings.defaultResourceDesc', '对应游戏服务器与语言版本')}
                          </p>
                        </div>
                        <div className="mp-s-ctrl">
                          <SelectDropdown
                            value={currentResValue}
                            ariaLabel={t('settings.defaultResource', '默认资源包')}
                            disabled={
                              activeInstance.isRunning ||
                              isSwitchingResource ||
                              webuiHotSwitchBlocked
                            }
                            className="min-w-[180px]"
                            triggerClassName="!h-8"
                            minMenuWidth={200}
                            options={resources.map((res) => {
                              const incompatible = Boolean(
                                res.controller &&
                                  res.controller.length > 0 &&
                                  currentCtrlName &&
                                  !res.controller.includes(currentCtrlName),
                              );
                              return {
                                value: res.name,
                                label: resolveI18nText(res.label, langMap) || res.name,
                                disabled: incompatible,
                                disabledReason: incompatible
                                  ? t('resource.incompatibleController')
                                  : undefined,
                              };
                            })}
                            onChange={(nextName) => void handleResourceChange(nextName)}
                          />
                        </div>
                      </div>
                    );
                  })()}
                </div>
              </section>
            )}

            {/* 05b: 任务行为 */}
            {showGroup('behavior') && (
              <section id="section-behavior" className="space-y-6 scroll-mt-4">
                <div className="space-y-1">
                  <h2 className="text-[15px] font-semibold text-text-primary pb-1">
                    自动对话与互动
                  </h2>
                  {gameKeysSection && gameKeysSection.option && gameKeysSection.option.length > 0 ? (
                    <div>
                      {gameKeysSection.option
                        .filter((key) => !!projectInterface?.option?.[key])
                        .map((optionKey) => (
                          <TaskOptionRow key={optionKey} optionKey={optionKey} />
                        ))}
                    </div>
                  ) : (
                    <p className="text-xs text-text-muted py-2">
                      加载接口配置后，将在此展示自动对话与互动选项。
                    </p>
                  )}
                </div>

                {(pickupSection || hasPickupSwitches || hasPickupKeywords) && (
                  <div className="space-y-1">
                    <h2 className="text-[15px] font-semibold text-text-primary pb-1">
                      自动拾取范围与过滤
                    </h2>
                    <div>
                      {hasPickupSwitches && (
                        <div className="mp-s-row">
                          <div className="min-w-0">
                            <div className="mp-s-label">拾取类型开关</div>
                            <p className="mp-s-desc">
                              控制「自动拾取」触发的目标类型，默认仅开启常规拾取
                            </p>
                          </div>
                          <div className="mp-s-ctrl flex-wrap gap-3">
                            {projectInterface?.option?.AssistPickupAllowPick && (
                              <span className="inline-flex items-center gap-1.5 text-xs text-text-secondary">
                                <span>常规拾取</span>
                                <SwitchButton
                                  value={readGlobalSwitch('AssistPickupAllowPick', true)}
                                  onChange={(v) => writeGlobalSwitch('AssistPickupAllowPick', v)}
                                />
                              </span>
                            )}
                            {projectInterface?.option?.AssistPickupAllowHarvest && (
                              <span className="inline-flex items-center gap-1.5 text-xs text-text-secondary">
                                <span>成熟作物</span>
                                <SwitchButton
                                  value={readGlobalSwitch('AssistPickupAllowHarvest', false)}
                                  onChange={(v) => writeGlobalSwitch('AssistPickupAllowHarvest', v)}
                                />
                              </span>
                            )}
                            {projectInterface?.option?.AssistPickupAllowSnowball && (
                              <span className="inline-flex items-center gap-1.5 text-xs text-text-secondary">
                                <span>雪球拾取</span>
                                <SwitchButton
                                  value={readGlobalSwitch('AssistPickupAllowSnowball', false)}
                                  onChange={(v) =>
                                    writeGlobalSwitch('AssistPickupAllowSnowball', v)
                                  }
                                />
                              </span>
                            )}
                          </div>
                        </div>
                      )}

                      {hasPickupKeywords && (
                        <div className="mp-s-row">
                          <div className="min-w-0">
                            <div className="mp-s-label">拾取关键词白名单与排除词</div>
                            <p className="mp-s-desc truncate">
                              {pickupWhitelist || pickupBlacklist
                                ? `${pickupWhitelist ? `白名单: ${pickupWhitelist}` : '白名单: 不限'} · ${pickupBlacklist ? `排除: ${pickupBlacklist}` : '排除: 无'}`
                                : '默认不限制关键词 · 可按名称精准限定或跳过特定采集物'}
                            </p>
                          </div>
                          <div className="mp-s-ctrl">
                            <button
                              type="button"
                              onClick={openPickupKeywordsModal}
                              className="inline-flex items-center gap-1 text-[13px] font-medium text-text-secondary hover:text-accent transition-colors"
                            >
                              <span>编辑关键词</span>
                              <ChevronRight className="w-4 h-4" />
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {extraSections.map((section) => (
                  <ExtraTaskSettingsSection
                    key={section.name}
                    section={section}
                    projectInterface={projectInterface}
                  />
                ))}

                {/* Bottom info hint box (05b) */}
                <div className="rounded-[10px] border border-border bg-bg-panel px-4 py-3 text-xs leading-5 text-text-secondary">
                  提示：「饥饿值为 0 时自动吃食物」位于各钓鱼任务参数或「常驻辅助」中；任务完成后关闭游戏或电脑操作请直接在任务队列末尾添加对应任务项。
                </div>
              </section>
            )}

            {/* 05c: 通用 */}
            {showGroup('general') && <GeneralSection />}

            {/* 05d: 快捷键 */}
            {showGroup('hotkeys') && <HotkeySection />}

            {/* 05e: 外观 */}
            {showGroup('appearance') && (
              <AppearanceSection
                onOpenCreateAccentModal={openCreateAccentModal}
                onOpenEditAccentModal={openEditAccentModal}
                onDeleteAccent={handleDeleteAccent}
              />
            )}

            {/* 05f: 高级 (merged AI Assistant + Web Server + Storage + Debug) */}
            {showGroup('advanced') && (
              <section id="section-advanced" className="space-y-6 scroll-mt-4">
                <div className="space-y-1">
                  <h2 className="text-[15px] font-semibold text-text-primary pb-1">
                    AI 助手与 Web 服务
                  </h2>
                  <AiAssistantSection compact />
                  <WebServerSection compact />
                </div>
                <DebugSection />
              </section>
            )}

            {/* 更新 */}
            {hasUpdateSource && showGroup('update') && (
              <UpdateSection checkTrigger={updateCheckTrigger} />
            )}

            {/* 关于 */}
            {showGroup('about') && <AboutSection />}
          </div>
        </div>
      </div>

      {/* 拾取关键词白名单/排除词弹窗 (05h) */}
      <DialogFrame
        open={pickupKeywordsOpen}
        onClose={() => setPickupKeywordsOpen(false)}
        width={480}
        title="自动拾取关键词过滤"
        description="来自「设置 › 任务行为」"
        closeLabel={t('common.close')}
        bodyClassName="space-y-4"
        footer={
          <>
            <button
              type="button"
              onClick={() => setPickupKeywordsOpen(false)}
              className="mp-btn mp-btn-sm"
            >
              {t('common.cancel')}
            </button>
            <button
              type="button"
              onClick={savePickupKeywords}
              className="mp-btn mp-btn-sm mp-btn-primary"
            >
              保存规则
            </button>
          </>
        }
      >
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="font-medium text-text-primary">补充触发词（白名单）</span>
            <span className="text-text-muted">默认留空不限制</span>
          </div>
          <input
            type="text"
            value={whitelistDraft}
            onChange={(e) => setWhitelistDraft(e.target.value)}
            placeholder="输入触发词，多个以逗号分隔"
            className="mp-input w-full"
          />
        </div>
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="font-medium text-text-primary">排除关键词（黑名单）</span>
            <span className="text-text-muted">命中即跳过按 F</span>
          </div>
          <input
            type="text"
            value={blacklistDraft}
            onChange={(e) => setBlacklistDraft(e.target.value)}
            placeholder="例如：杂草, 告示牌"
            className="mp-input w-full"
          />
        </div>
      </DialogFrame>

      {/* 自定义强调色编辑模态框 */}
      <CustomAccentModal
        isOpen={isAccentModalOpen}
        editingAccent={editingAccent}
        onClose={handleCloseAccentModal}
        onSave={handleSaveAccent}
      />

      {/* 删除自定义强调色确认框 */}
      <ConfirmDialog
        open={!!pendingDeleteAccentId}
        title={t('settings.deleteCustomAccent')}
        message={t('settings.deleteCustomAccentConfirm')}
        confirmText={t('common.delete')}
        cancelText={t('common.cancel')}
        destructive
        onConfirm={() => {
          if (pendingDeleteAccentId) {
            performDeleteCustomAccent(pendingDeleteAccentId);
          }
          setPendingDeleteAccentId(null);
        }}
        onCancel={() => setPendingDeleteAccentId(null)}
      />

      {/* 撤销删除提示条 */}
      {undoDeletedAccent && (
        <div className="mxu-overlay-surface fixed bottom-4 left-1/2 -translate-x-1/2 z-50 flex items-center gap-3 px-4 py-2.5 rounded-xl border border-border bg-bg-secondary shadow-xl text-sm">
          <span className="text-text-primary">
            {t('settings.customAccentDeleted', { name: undoDeletedAccent.name })}
          </span>
          <button
            type="button"
            onClick={handleUndoDeleteAccent}
            className="mp-btn mp-btn-sm mp-btn-primary"
          >
            {t('common.undo')}
          </button>
        </div>
      )}
    </div>
  );
}
