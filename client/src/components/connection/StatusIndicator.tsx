import { useTranslation } from 'react-i18next';
import { Loader2, Wifi, WifiOff, CheckCircle } from 'lucide-react';
import { getLinuxDeviceName } from '@/services/controller';
import type { ConnectionPanelModel } from './useConnectionPanel';

export function StatusIndicator({
  isConnecting,
  isConnected,
  isResourceLoaded,
  currentResource,
  getResourceDisplayName,
  currentController,
  getControllerDisplayName,
  activeInstance,
  controllerType,
  linuxNeeds,
}: ConnectionPanelModel['statusIndicator']) {
  const { t } = useTranslation();
  // 截断文本并添加省略号
  const truncateText = (text: string, maxLength: number) => {
    if (text.length <= maxLength) return text;
    return text.slice(0, maxLength) + '...';
  };

  // 获取设备显示文本（优先显示具体设备名）
  const getDeviceStatusText = () => {
    const savedDevice = activeInstance?.savedDevice;
    if (savedDevice?.adbDeviceName) {
      return truncateText(savedDevice.adbDeviceName, 6);
    }
    if (savedDevice?.windowName) {
      return truncateText(savedDevice.windowName, 6);
    }
    if (controllerType === 'Linux' && savedDevice) {
      // Linux：按当前配置输出实际使用的设备（portal/uinput 等忽略残留的 gamescope-<n>）
      return truncateText(
        getLinuxDeviceName(
          currentController,
          {
            wlrSocketPath: savedDevice.wlrSocketPath,
            gamescopeDisplayNo: savedDevice.gamescopeDisplayNo,
          },
          { portal: t('controller.portal'), linux: t('controller.linux') },
        ),
        24,
      );
    }
    if (savedDevice?.wlrSocketPath) {
      return truncateText(savedDevice.wlrSocketPath, 6);
    }
    if (savedDevice?.gamescopeDisplayNo !== undefined) {
      return `gamescope-${savedDevice.gamescopeDisplayNo}`;
    }
    if (savedDevice?.playcoverAddress) {
      return truncateText(savedDevice.playcoverAddress, 6);
    }
    // 没有设备名时回退到控制器名称
    if (currentController) {
      return getControllerDisplayName(currentController);
    }
    return t('controller.disconnected');
  };

  // 判断是否有历史设备记录（按当前控制器配置筛选：不依赖 gamescope 的配置不把残留的 gamescopeDisplayNo 视为历史设备）
  const hasHistoricalDevice = () => {
    const s = activeInstance?.savedDevice;
    if (!s) return false;
    return (
      s.adbDeviceName ||
      s.windowName ||
      (controllerType === 'WlRoots' && s.wlrSocketPath) ||
      (controllerType === 'Linux' &&
        ((s.gamescopeDisplayNo !== undefined &&
          (linuxNeeds?.needGamescopeNode || linuxNeeds?.needEisSocket)) ||
          (s.wlrSocketPath && linuxNeeds?.needWlrSocket))) ||
      s.playcoverAddress
    );
  };

  return (
    <div className="flex items-center gap-2">
      {isConnecting ? (
        <span className="flex items-center gap-1 text-accent text-xs">
          <Loader2 className="w-3 h-3 animate-spin" />
          {t('controller.connecting')}
        </span>
      ) : isConnected ? (
        <span
          className="flex items-center gap-1 text-success text-xs"
        >
          <Wifi className="w-3 h-3" />
          {getDeviceStatusText()}
        </span>
      ) : hasHistoricalDevice() && currentController ? (
        <span
          className="flex items-center gap-1 text-text-muted text-xs"
        >
          <WifiOff className="w-3 h-3" />
          {getDeviceStatusText()}
        </span>
      ) : (
        <span className="flex items-center gap-1 text-text-muted text-xs">
          <WifiOff className="w-3 h-3" />
          {t('controller.disconnected')}
        </span>
      )}
      {isResourceLoaded && currentResource && (
        <span
          className="flex items-center gap-1 text-success text-xs"
          data-mp-tooltip={getResourceDisplayName(currentResource)}
        >
          <CheckCircle className="w-3 h-3" />
          {truncateText(getResourceDisplayName(currentResource), 6)}
        </span>
      )}
    </div>
  );
}
