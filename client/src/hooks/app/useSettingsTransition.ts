import { useState, useEffect, useCallback } from 'react';
import { useAppStore } from '@/stores/appStore';
import { motionAllowed } from '@/utils/controlMotion';
import type { AppBindings } from './useAppBindings';

// 页面过渡动画时长（ms）
const PAGE_TRANSITION_DURATION = 120;

export function useSettingsTransition(bindings: AppBindings) {
  const { currentPage, setCurrentPage } = bindings;
  // 页面过渡状态
  const [isSettingsExiting, setIsSettingsExiting] = useState(false);

  // 带退出动画的设置页面关闭
  const closeSettingsWithAnimation = useCallback(() => {
    if (motionAllowed()) setIsSettingsExiting(true);
    else setCurrentPage('main');
  }, [setCurrentPage]);

  useEffect(() => {
    if (!isSettingsExiting) return;
    if (currentPage !== 'settings') {
      setIsSettingsExiting(false);
      return;
    }
    const timer = window.setTimeout(() => {
      if (useAppStore.getState().currentPage === 'settings') setCurrentPage('main');
      setIsSettingsExiting(false);
    }, PAGE_TRANSITION_DURATION);
    return () => window.clearTimeout(timer);
  }, [currentPage, isSettingsExiting, setCurrentPage]);
  return { isSettingsExiting, closeSettingsWithAnimation };
}
