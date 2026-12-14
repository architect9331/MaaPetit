import React, { useEffect, useState } from 'react';
import { isTauri } from './utils/paths';
import ReactDOM from 'react-dom/client';
import { AppTooltipProvider } from './components/ui/Tooltip';
import '@fontsource-variable/noto-sans-sc';
import App from './App';
import { FishingOverlayApp } from './components/FishingOverlayApp';
import MinimapOverlay from './windows/MinimapOverlay';
import { DebugOverlayApp } from './components/DebugOverlayApp';
import { installAutoTruncateTitle } from './utils/autoTruncateTitle';
import './i18n';
import { useTranslation } from 'react-i18next';
import './index.css';
import './maapetit.css';

const windowParam = new URLSearchParams(window.location.search).get('window');
const isFishingOverlay = windowParam === 'fishing-overlay';
const isMinimapWindow = windowParam === 'minimap';
const isDebugOverlay = windowParam === 'debug-overlay';

class MinimapErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('[minimap] overlay render crashed:', error, info);
  }

  render() {
    if (this.state.error) {
      return (
        <div className="w-screen h-screen flex flex-col items-center justify-center gap-2 bg-slate-950/90 text-slate-100 p-4 text-xs rounded-xl border border-red-500/40">
          <div className="font-semibold text-red-300">小地图渲染异常</div>
          <div className="text-slate-300 text-center break-all max-w-full">
            {this.state.error.message}
          </div>
          <button
            type="button"
            onClick={() => this.setState({ error: null })}
            className="px-3 py-1 rounded bg-sky-600 hover:bg-sky-500 text-white"
          >
            重试渲染
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

if (isFishingOverlay) {
  document.documentElement.classList.add('maapetit-overlay-window');
  document.body.classList.add('maapetit-overlay-window');
} else if (isMinimapWindow) {
  document.documentElement.classList.add('minimap-transparent');
} else if (!isDebugOverlay) {
  installAutoTruncateTitle();
}

function BrowserSession() {
  const { t } = useTranslation();
  const [status, setStatus] = useState<'checking' | 'login' | 'ready' | 'error'>('checking');
  const [error, setError] = useState('');
  useEffect(() => {
    let disposed = false;
    const check = async () => {
      try {
        const response = await fetch('/api/heartbeat', { cache: 'no-store' });
        if (disposed) return;
        if (response.status === 401) setStatus('login');
        else if (response.ok && response.headers.get('content-type')?.includes('json')) setStatus('ready');
        else if (import.meta.env.DEV) setStatus('ready');
        else setStatus(previous => previous === 'ready' ? previous : 'error');
      } catch { if (!disposed) setStatus(previous => previous === 'ready' ? previous : 'error'); }
    };
    void check();
    const timer = window.setInterval(check, 30000);
    return () => { disposed = true; window.clearInterval(timer); };
  }, []);
  if (status === 'ready') return <App />;
  if (status === 'checking') return null;
  return (
    <main className="grid min-h-screen place-items-center bg-bg-primary text-text-primary">
      <form className="mp-card w-full max-w-sm space-y-4 p-6" onSubmit={async event => {
        event.preventDefault();
        const code = new FormData(event.currentTarget).get('code');
        try {
          const response = await fetch('/api/session/pair', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(String(code).trim()),
          });
          if (response.ok) window.location.reload();
          else setError(t('webserver.invalidCode'));
        } catch { setStatus('error'); }
      }}>
        <h1 className="text-xl font-bold">MaaPetit Web</h1>
        {status === 'error' ? <p>{t('webserver.unavailable')}</p> : <>
          <label htmlFor="code">{t('webserver.pairPrompt')}</label>
          <input className="w-full rounded border p-2" id="code" name="code" required type="password" autoComplete="one-time-code" />
          <button className="rounded bg-blue-600 px-4 py-2 text-white">{t('webserver.connect')}</button>
          <p role="alert">{error}</p>
        </>}
      </form>
    </main>
  );
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {isFishingOverlay ? (
      <FishingOverlayApp />
    ) : isMinimapWindow ? (
      <MinimapErrorBoundary>
        <MinimapOverlay />
      </MinimapErrorBoundary>
    ) : isDebugOverlay ? (
      <DebugOverlayApp />
    ) : (
      <AppTooltipProvider delayDuration={300}>
        {isTauri() ? <App /> : <BrowserSession />}
      </AppTooltipProvider>
    )}
  </React.StrictMode>,
);
