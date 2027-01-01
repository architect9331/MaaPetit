import { useEffect, useRef } from 'react';
import { useAppStore } from '@/stores/appStore';
import type { ConfigRecoveryNotice } from '@/stores/configFile';
import i18n from '@/i18n';
import { toast } from 'sonner';
import { isTauri } from '@/utils/windowUtils';
import type { AppBindings } from './useAppBindings';

export function useStartupNotices(bindings: AppBindings) {
  const { loadingState } = bindings;
  // 启动阶段（LoadingScreen）与主界面是两棵不同的树，Toaster 会随切换重挂；
  // 加载期间弹出的 toast 会随之丢失，因此先记录，等主界面挂载后再提示。
  const pendingLockedBannerRef = useRef(0);
  const pendingRecoveryRef = useRef<ConfigRecoveryNotice | null>(null);
  useEffect(() => {
    if (loadingState !== 'success') return;
    const lockedCount = pendingLockedBannerRef.current;
    if (lockedCount > 0) {
      pendingLockedBannerRef.current = 0;
      toast.warning(
        i18n.t('config.lockedSecretsBanner', { count: lockedCount }),
        isTauri()
          ? {
              duration: 10000,
              action: {
                label: i18n.t('config.resetLockedSecretsButton'),
                onClick: () => {
                  useAppStore.getState().setSettingsTargetSection('notification');
                  useAppStore.getState().setCurrentPage('settings');
                },
              },
            }
          : undefined,
      );
    }
    const recovery = pendingRecoveryRef.current;
    if (recovery) {
      pendingRecoveryRef.current = null;
      if (recovery.kind === 'restored') {
        toast.warning(
          i18n.t('config.recoveredFromBackup', { time: recovery.backupTime ?? '' }),
        );
      } else {
        toast.error(i18n.t('config.recoveryFailed'));
      }
    }
  }, [loadingState]);
  return { pendingLockedBannerRef, pendingRecoveryRef };
}
