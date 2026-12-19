import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { SearchInput } from '@/components/ui/SearchInput';
import { getInterfaceLangKey } from '@/i18n';
import { isDebugVersion } from '@/services/updateService';
import { useAppStore } from '@/stores/appStore';
import { matchesPinyinQuery } from '@/utils/pinyinSearch';
import { isTauri, isWindowsOS } from '@/utils/paths';
import { stripInlineRichText } from '@/utils/richText';
import type { TocItem } from './navigation';

export type SearchTarget = { section: string; label?: string; option?: string; anchor?: string };
type Result = SearchTarget & { title: string; page: string };

// Only the active pane is mounted. Index labels without mounting inactive settings
// (several of them start native requests or subscriptions on mount).
function settingsKeys(desktop: boolean, windows: boolean): Record<string, string[]> {
  const { backgroundImage, fishingOverlay, devMode, projectInterface } = useAppStore.getState();
  const debugBuild = import.meta.env.DEV || isDebugVersion(projectInterface?.version);
  const island = fishingOverlay.uiMode === 'dynamic-island';
  return {
    appearance: [
      'settings.language', 'settings.theme', 'settings.accentColor', 'settings.backgroundImage',
      ...(backgroundImage ? ['settings.backgroundOpacity', 'settings.backgroundBlur', 'settings.matchWallpaper'] : []),
      'settings.interfaceMotionEnabled', 'settings.showOptionPreview', 'settings.confirmBeforeDelete',
      ...(desktop ? ['settings.resetWindowLayout'] : []),
    ],
    startup: [
      ...(desktop ? ['settings.autoStart', 'settings.minimizeToTray'] : []),
      'settings.autoStartInstance', 'settings.autoRunOnLaunch', 'settings.multiAccountStats',
      'settings.aggregatorSource.title',
    ],
    overlays: [
      'minimap.autoShowLabel',
      ...(windows ? ['settings.fishingOverlay'] : []),
      ...(windows && fishingOverlay.enabled ? [
        'settings.fishingOverlayUiMode', 'settings.overlayAntiCapture', 'settings.fishingOverlayShowMode',
        'settings.fishingOverlayPlacementMode', 'settings.fishingOverlayPosition', 'settings.fishingOverlayClickThrough',
        ...(island ? ['settings.fishingIslandTheme', 'settings.fishingIslandCollapseMode',
          'settings.fishingIslandAutoExpand', 'settings.fishingIslandOpacity',
          ...(fishingOverlay.islandCollapseMode === 'auto-dot' ? ['settings.fishingIslandAutoCollapseSec'] : []),
        ] : ['settings.fishingOverlayDefaultState', 'settings.fishingOverlayOpacity']),
      ] : []),
    ],
    'game-engine': [
      'settings.cards.displayAndCapture', 'settings.cards.engineAndCompat', 'debug.tcpCompatMode',
      ...(windows ? ['settings.hdrCapture', 'settings.hdrBrightness', 'settings.releaseWindowWhenIdle'] : []),
    ],
    'runtime-hotkeys': [
      'settings.hotkeys', 'settings.hotkeysStartTasks', 'settings.hotkeysStopTasks',
      'residentAssist.hotkeyToggleLabel', 'settings.hotkeysGlobal',
    ],
    notification: [
      'notification.enable', 'notification.sendWhenError', 'notification.sendWhenComplete',
      'notification.sendWhenStopped', 'notificationReport.includeFishingStats', 'notification.fishing',
      'notification.reportGroup', 'notificationReport.detailLevel', 'notificationReport.previewTitle',
      'notification.qqFormat', 'notification.addDestination',
    ],
    remote: [
      'webserver.devices', 'notification.botRemoteCardTitle', 'notification.botCommands', 'notification.botControl',
      ...(desktop ? ['webserver.enabled', 'webserver.allowLanAccess', 'webserver.port',
        'webserver.address', 'aiAssistantSection.title', 'aiAssistantSection.allowWrite'] : []),
    ],
    'data-privacy': [
      'settings.cards.storageAndLogs', 'debug.exportLogs', 'debug.clearLogFiles', 'debug.clearCache',
      'debug.logRetention', 'settings.autoClearLogsOnLaunch', 'settings.helpImproveSoftware',
      'settings.helpImproveDiagnostics', 'settings.helpImproveUsageTelemetry', 'settings.helpImproveCoastalSamples',
    ],
    update: [
      'changelog.viewButton',
      ...(desktop && !debugBuild ? ['silentUpdate.autoUpdate', 'mirrorChyan.checkUpdate', 'extraSettings.customMirrorsTitle'] : []),
      ...(!desktop || !debugBuild ? ['mirrorChyan.channel', 'settings.cards.networkProxy',
        'proxy.url', 'settings.cards.downloadAcceleration', 'mirrorChyan.cdk', 'mirrorChyan.githubToken'] : []),
    ],
    debug: [
      'debug.devMode', 'debug.saveDraw', 'settings.cards.envDiagnostics',
      'debug.maafwVersion', 'debug.systemInfo',
      ...(desktop && windows ? ['debug.debugOverlayTitle', ...(devMode ? ['debug.videoPreview', 'debug.saveReplay'] : [])] : []),
    ],
    feedback: ['docs.faq', 'feedback.problem', 'feedback.steps', 'feedback.expected', 'feedback.preview', 'feedback.includeLogs'],
    about: ['docs.center', 'changelog.viewButton', 'welcome.viewAgain', 'about.supportProject',
      'about.freeNoticeTitle', 'about.contact', 'about.license'],
  };
}

function search(pages: TocItem[], query: string, t: (key: string) => string): Result[] {
  const { backendOS, projectInterface, language, resolveI18nText, instances, activeInstanceId } = useAppStore.getState();
  const windows = isWindowsOS(backendOS);
  const labels = settingsKeys(isTauri(), windows);
  const result: Result[] = [];
  const related: Result[] = [];
  const words = query.trim().split(/\s+/);
  const controller = instances.find(i => i.id === activeInstanceId)?.controllerName ?? projectInterface?.controller[0]?.name;
  for (const { id: section, labelKey } of pages) {
    const page = t(labelKey);
    const add = (title: string, key: string, option?: string) => {
      if (!title || (!option && title === key) || title.includes('{{')) return;
      const aliases: string[] = [];
      if (key === 'settings.backgroundImage') aliases.push(t('settings.matchWallpaper'), t('settings.backgroundBlur'), t('settings.backgroundOpacity'));
      if (key === 'notification.addDestination') aliases.push(t('notification.channelCustomWebhook'), t('notification.channelQqBot'), 'Weixin', '微信');
      if (key === 'webserver.enabled') aliases.push(t('webserver.title'));
      const matches = (word: string) => matchesPinyinQuery(word, title, ...aliases, option);
      const direct = words.every(matches);
      if (!direct && (words.length === 1 || !words.every(word => matches(word) || matchesPinyinQuery(word, page)))) return;
      const item = { section, page, title, label: key === labelKey ? undefined : title, option };
      if (title.toLowerCase() === query.trim().toLowerCase()) result.unshift(item);
      else if (direct) result.push(item);
      else related.push(item);
    };
    add(page, labelKey);
    for (const key of labels[section] ?? []) add(t(key), key);
    if (section !== 'game-engine' && section !== 'runtime-hotkeys') continue;
    for (const group of projectInterface?.setting ?? []) {
      if (section === 'game-engine'
        ? group.name !== 'game_engine' && !(group.name === 'macos_host' && controller === 'petit_macos')
        : !['game_keys', 'task_behavior', 'pickup_assist'].includes(group.name)) continue;
      for (const key of group.option ?? []) {
        if (group.name === 'game_engine' && !['GameDisplayProfile', 'DirectMLAcceleration', 'PlayerPositionCalibration'].includes(key)) continue;
        if (key === 'TaskKeepAwake' && !windows) continue;
        const def = projectInterface?.option?.[key];
        if (def) add(stripInlineRichText(resolveI18nText(def.label, getInterfaceLangKey(language)) || key), key, key);
      }
    }
  }
  return result.concat(related);
}

export function findSetting(pane: HTMLElement, label?: string, option?: string): HTMLElement | null {
  if (option) return pane.querySelector('[data-setting-option="' + CSS.escape(option) + '"]');
  if (!label) return null;
  const walker = document.createTreeWalker(pane, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const el = node.parentElement;
    if (!el || node.textContent?.trim() !== label || el.closest('[hidden]')) continue;
    return el.closest<HTMLElement>('.mp-set-row, summary, h3, label') ?? el;
  }
  return pane.querySelector('[aria-label="' + CSS.escape(label) + '"]');
}

export function SettingsSearch({ pages, onSelect }: { pages: TocItem[]; onSelect: (target: SearchTarget) => void }) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const list = useId();
  const input = useRef<HTMLInputElement>(null);
  const open = !!query.trim();
  const results = open ? search(pages, query, t) : [];
  const active = Math.min(index, results.length - 1);
  const change = (value: string) => {
    setQuery(value);
    setIndex(0);
  };
  const choose = (item: Result) => {
    change('');
    onSelect(item);
  };

  useEffect(() => {
    const focusSearch = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'f' || event.altKey || event.shiftKey) return;
      if (document.querySelector('[aria-modal="true"], dialog[open]')) return;
      event.preventDefault();
      input.current?.focus();
      input.current?.select();
    };
    window.addEventListener('keydown', focusSearch);
    return () => window.removeEventListener('keydown', focusSearch);
  }, []);

  useEffect(() => {
    document.getElementById(list + active)?.scrollIntoView({ block: 'nearest' });
  }, [active, list, query]);

  return (
    <div className="relative min-w-0 w-64" onBlur={e => {
      if (!e.currentTarget.contains(e.relatedTarget)) change('');
    }}>
      <SearchInput ref={input} value={query} onChange={change} placeholder={t('settings.searchPlaceholder')}
        clear={{ label: t('settings.clearSearch'), onClick: () => change('') }}
        role="combobox" aria-autocomplete="list" aria-expanded={open} aria-controls={open ? list : undefined}
        aria-activedescendant={active >= 0 ? list + active : undefined}
        onKeyDown={e => {
          if (!open || e.nativeEvent.isComposing) return;
          if (e.key === 'Escape') change('');
          else if (e.key === 'Enter' && active >= 0) choose(results[active]);
          else if (e.key === 'ArrowDown' && results.length) setIndex(Math.min(active + 1, results.length - 1));
          else if (e.key === 'ArrowUp') setIndex(Math.max(active - 1, 0));
          else return;
          e.preventDefault();
          e.stopPropagation();
        }}
      />
      {open && (
        <div id={list} role="listbox" aria-label={t('settings.searchPlaceholder')}
          className="absolute left-0 top-full mt-1 max-h-[min(50vh,360px)] w-full overflow-y-auto rounded-panel border border-border bg-bg-elevated p-1 shadow-[var(--mp-shadow-popover)]"
          onMouseDown={e => { if (e.target !== e.currentTarget) e.preventDefault(); }}>
          {!results.length && <div role="status" className="p-2 text-xs text-text-muted">{t('settings.searchEmpty')}</div>}
          {results.map((item, i) => (
            <button key={i} id={list + i} role="option" type="button" tabIndex={-1}
              aria-selected={active === i} onClick={() => choose(item)}
              className="block w-full rounded-md px-2 py-1.5 text-left text-body text-text-primary hover:bg-bg-hover aria-selected:bg-bg-hover">
              {item.title}
              {item.label && <span className="block text-caption text-text-muted">{item.page}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
