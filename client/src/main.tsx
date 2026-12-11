import React from 'react';
import ReactDOM from 'react-dom/client';
import { AppTooltipProvider } from './components/ui/Tooltip';
import '@fontsource-variable/noto-sans-sc';
import App from './App';
import { FishingOverlayApp } from './components/FishingOverlayApp';
import { installAutoTruncateTitle } from './utils/autoTruncateTitle';
import { isLinux } from './utils/paths';
import './i18n';
import './index.css';
import './maapetit.css';

const windowParam = new URLSearchParams(window.location.search).get('window');
const isFishingOverlay = windowParam === 'fishing-overlay';

if (isFishingOverlay) {
  document.documentElement.classList.add('maapetit-overlay-window');
  document.body.classList.add('maapetit-overlay-window');
} else {
  installAutoTruncateTitle();
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {isFishingOverlay ? (
      // Linux 禁用钓鱼悬浮窗（Rust 侧同样不会创建该窗口），收到请求也不渲染 HUD。
      !isLinux() && <FishingOverlayApp />
    ) : (
      <AppTooltipProvider delayDuration={300}>
        <App />
      </AppTooltipProvider>
    )}
  </React.StrictMode>,
);
