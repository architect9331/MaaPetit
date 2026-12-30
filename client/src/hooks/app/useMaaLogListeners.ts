import { useEffect } from 'react';
import { useMaaCallbackLogger, useMaaAgentLogger } from './useMaaCallbackLogger';
import { useStarOrderReminder } from './useStarOrderReminder';
import { startGlobalCallbackListener } from '@/services/callbackCache';

export function useMaaLogListeners() {
  // 启用 MAA 回调日志监听
  useMaaCallbackLogger();
  useStarOrderReminder();
  useMaaAgentLogger();

  useEffect(() => {
    void startGlobalCallbackListener().catch(() => {});
  }, []);
}
