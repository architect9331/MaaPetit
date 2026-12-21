import { setExplorationEnabled, useExplorationStore } from '@/services/explorationService';
import { explorationFeatures } from '@/types/exploration';
import { useEffect } from 'react';
import { useAppStore } from '@/stores/appStore';
import { invoke } from '@tauri-apps/api/core';
import { useUiScaleStore } from '@/stores/uiScaleStore';
import { bindGlobalHotkeys, isGlobalHotkeyActive } from '@/services/globalHotkeys';
import { loggers } from '@/utils/logger';
import { toast } from 'sonner';
import { isTauri } from '@/utils/windowUtils';
import type { AppBindings } from './useAppBindings';

const NON_TEXT_INPUT_TYPES = new Set([
  'button',
  'checkbox',
  'color',
  'file',
  'image',
  'radio',
  'range',
  'reset',
  'submit',
]);

const log = loggers.app;

export function useAppHotkeys(bindings: AppBindings) {
  const { t } = bindings;
  // 禁用浏览器默认右键菜单（让自定义菜单生效）
  useEffect(() => {
    const handleContextMenu = (e: MouseEvent) => {
      // 允许输入框和文本区域的默认右键菜单
      const target = e.target as HTMLElement;
      if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable) {
        return;
      }
      e.preventDefault();
    };

    document.addEventListener('contextmenu', handleContextMenu);
    return () => document.removeEventListener('contextmenu', handleContextMenu);
  }, []);

  // 屏蔽浏览器默认快捷键 & 应用内快捷键
  const devMode = useAppStore((state) => state.devMode);

  // 生成统一的快捷键组合字符串，例如：Ctrl+Shift+F10、Alt+Enter、F10
  function getKeyCombo(e: KeyboardEvent): string {
    const parts: string[] = [];
    if (e.ctrlKey || e.metaKey) parts.push('Ctrl');
    if (e.altKey) parts.push('Alt');
    if (e.shiftKey) parts.push('Shift');

    let key = e.key;
    // 过滤纯修饰键
    if (key === 'Control' || key === 'Shift' || key === 'Alt' || key === 'Meta') {
      return parts.join('+');
    }

    // 统一大小写：Function 键保持原样，其他转大写单字母
    if (/^f\d+$/i.test(key)) {
      key = key.toUpperCase();
    } else if (key.length === 1) {
      key = key.toUpperCase();
    }

    parts.push(key);
    return parts.join('+');
  }

  useEffect(() => {
    const shouldIgnoreHotkey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (!el) return false;
      // 输入场景不触发（避免在输入框/文本编辑时误触）
      const tag = el.tagName?.toLowerCase();
      if (tag === 'input') {
        const type = (el as HTMLInputElement).type?.toLowerCase() ?? '';
        return !NON_TEXT_INPUT_TYPES.has(type);
      }
      if (tag === 'textarea' || tag === 'select') return true;
      if (el.isContentEditable) return true;
      const role = el.getAttribute?.('role');
      if (role === 'textbox') return true;
      return false;
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      const isCtrlOrMeta = e.ctrlKey || e.metaKey;

      // F5 - 刷新（生产环境下，开发模式关闭时屏蔽）
      if (e.key === 'F5' && import.meta.env.PROD && !devMode) {
        e.preventDefault();
        return;
      }

      // Ctrl/Cmd 组合键
      if (isCtrlOrMeta) {
        // Ctrl+R 刷新（生产环境下，开发模式关闭时屏蔽）
        if (e.key.toLowerCase() === 'r' && import.meta.env.PROD && !devMode) {
          e.preventDefault();
          return;
        }

        const blockedKeys = [
          'f', // 搜索
          's', // 保存
          'u', // 查看源代码
          'p', // 打印
          'g', // 查找下一个
          'j', // 下载
          'h', // 历史记录
          'd', // 书签
          'n', // 新窗口
          't', // 新标签页
          'w', // 关闭标签页
        ];

        if (blockedKeys.includes(e.key.toLowerCase())) {
          e.preventDefault();
          return;
        }

        // Ctrl+Shift 组合键
        if (e.shiftKey) {
          const blockedShiftKeys = [
            'i', // 开发者工具
            't', // 恢复标签页
            'n', // 新隐私窗口
          ];
          if (blockedShiftKeys.includes(e.key.toLowerCase())) {
            e.preventDefault();
            return;
          }
        }
      }

      // 应用内快捷键：开始/结束任务（默认 F10/F11，可在设置中自定义，支持组合键）
      // 使用自定义事件通知 Toolbar 组件，以复用现有启动/停止逻辑
      if (e.repeat) return;
      if (shouldIgnoreHotkey(e)) return;
      const combo = getKeyCombo(e);
      if (!combo) {
        return;
      }

      const { hotkeys } = useAppStore.getState();
      // 桌面端仅跳过已成功注册的按键。远程 Web 保持原有的全局模式行为。
      if (hotkeys?.globalEnabled && (!isTauri() || isGlobalHotkeyActive(combo))) return;

      const startKey = hotkeys?.startTasks || 'F10';
      const stopKey = hotkeys?.stopTasks || 'F11';
      const toggleDialogueKey = hotkeys?.toggleDialogue || 'F9';

      if (combo === startKey) {
        e.preventDefault();
        document.dispatchEvent(
          new CustomEvent('mxu-start-tasks', { detail: { source: 'hotkey', combo } }),
        );
        return;
      }

      if (combo === stopKey) {
        e.preventDefault();
        document.dispatchEvent(
          new CustomEvent('mxu-stop-tasks', { detail: { source: 'hotkey', combo } }),
        );
        return;
      }

      if (combo === toggleDialogueKey && isTauri()) {
        e.preventDefault();
        const store = useAppStore.getState();
        const assistOn = useExplorationStore.getState().enabled;
        const next = !assistOn;
        if (next) {
          const hasAny = explorationFeatures.some(({ key }) => !!store.explorationSettings[key]);
          if (!hasAny) {
            for (const feature of explorationFeatures) {
              store.setExplorationFeature(feature.key, feature.defaultValue);
            }
          }
          setExplorationEnabled(true);
        } else {
          setExplorationEnabled(false);
        }
        toast.info(
          next
            ? t('residentAssist.toastEnabled', { hotkey: toggleDialogueKey })
            : t('residentAssist.toastPaused', { hotkey: toggleDialogueKey }),
          {
            id: 'dialogue-hotkey-toggle',
          },
        );
        return;
      }

      // 保留用户已有的任务快捷键优先级，不接管浏览器缩放。
      if (combo === 'Ctrl+0' && isTauri() && !e.defaultPrevented && !isGlobalHotkeyActive(combo)) {
        e.preventDefault();
        void useUiScaleStore.getState().apply(100);
        return;
      }

      // F12 - 开发者工具（生产环境屏蔽）
      if (e.key === 'F12' && import.meta.env.PROD) {
        e.preventDefault();
        return;
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [devMode]);

  // 全局快捷键（窗口失焦时也生效；支持键盘及鼠标中键/侧键）
  const hotkeys = useAppStore((state) => state.hotkeys);
  const minimapEditHotkey = useAppStore((state) => state.minimapSettings.editHotkey);
  useEffect(() => {
    const { setGlobalHotkeyError } = useAppStore.getState();
    setGlobalHotkeyError(null);
    if (!isTauri()) return;
    const minimapKey = minimapEditHotkey?.trim();
    if (!hotkeys?.globalEnabled && !minimapKey) return;

    const startKey = hotkeys?.startTasks || 'F10';
    const stopKey = hotkeys?.stopTasks || 'F11';
    const toggleDialogueKey = hotkeys?.toggleDialogue || 'F9';

    const formatHotkeyLabel = (k: string) =>
      k === 'MouseX1'
        ? t('mouseKey.x1')
        : k === 'MouseX2'
          ? t('mouseKey.x2')
          : k === 'MouseMiddle'
            ? t('mouseKey.middle')
            : k;

    const GLOBAL_HOTKEY_THROTTLE_MS = 1000;
    const DIALOGUE_TOGGLE_THROTTLE_MS = 400;
    let lastStartTime = 0;
    let lastDialogueToggleTime = 0;

    const triggerAction = (action: 'start' | 'stop' | 'toggleDialogue' | 'minimapEdit') => {
      const capture = document.documentElement.dataset.maapetitKeyCapture;
      if (capture === 'active' || Number(capture) > Date.now()) return;
      const now = Date.now();
      if (action === 'minimapEdit') {
        void invoke<boolean>('get_minimap_edit_mode')
          .then((cur) => invoke('set_minimap_edit_mode', { editing: !cur }))
          .catch((err) => log.warn('切换小地图编辑态失败:', err));
      } else if (action === 'start') {
        if (now - lastStartTime < GLOBAL_HOTKEY_THROTTLE_MS) return;
        lastStartTime = now;
        document.dispatchEvent(
          new CustomEvent('mxu-start-tasks', {
            detail: { source: 'global-hotkey', combo: startKey },
          }),
        );
      } else if (action === 'stop') {
        document.dispatchEvent(
          new CustomEvent('mxu-stop-tasks', {
            detail: { source: 'global-hotkey', combo: stopKey },
          }),
        );
      } else if (action === 'toggleDialogue') {
        if (now - lastDialogueToggleTime < DIALOGUE_TOGGLE_THROTTLE_MS) return;
        lastDialogueToggleTime = now;
        const store = useAppStore.getState();
        const assistOn = useExplorationStore.getState().enabled;
        const next = !assistOn;
        const label = formatHotkeyLabel(toggleDialogueKey);
        if (next) {
          const hasAny = explorationFeatures.some(({ key }) => !!store.explorationSettings[key]);
          if (!hasAny) {
            for (const feature of explorationFeatures) {
              store.setExplorationFeature(feature.key, feature.defaultValue);
            }
          }
          setExplorationEnabled(true);
        } else {
          setExplorationEnabled(false);
        }
        toast.info(
          next
            ? t('residentAssist.toastEnabled', { hotkey: label })
            : t('residentAssist.toastPaused', { hotkey: label }),
          {
            id: 'dialogue-hotkey-toggle',
          },
        );
      }
    };

    const taskKeys = hotkeys?.globalEnabled
      ? { start: startKey, stop: stopKey, toggleDialogue: toggleDialogueKey }
      : {};
    return bindGlobalHotkeys(
      { ...taskKeys, minimapEdit: minimapKey },
      triggerAction,
      setGlobalHotkeyError,
    );
  }, [hotkeys?.globalEnabled, hotkeys?.startTasks, hotkeys?.stopTasks, hotkeys?.toggleDialogue, minimapEditHotkey]);
}
