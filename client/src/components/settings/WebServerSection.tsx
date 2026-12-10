import { useTranslation } from 'react-i18next';
import { ExternalLink } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { isTauri, loggers } from '@/utils';
import { useAppStore } from '@/stores/appStore.ts';
import { useShallow } from 'zustand/react/shallow';
import { SwitchButton } from '@/components/FormControls.tsx';

export function WebServerSection({ compact = false }: { compact?: boolean }) {
  const { t } = useTranslation();
  const {
    allowLanAccess,
    setAllowLanAccess,
    webServerEnabled,
    setWebServerEnabled,
    webServerPort: configuredPort,
    setWebServerPort: setConfiguredPort,
  } = useAppStore(
    useShallow((state) => ({
      allowLanAccess: state.allowLanAccess,
      setAllowLanAccess: state.setAllowLanAccess,
      webServerEnabled: state.webServerEnabled,
      setWebServerEnabled: state.setWebServerEnabled,
      webServerPort: state.webServerPort,
      setWebServerPort: state.setWebServerPort,
    })),
  );
  const [showRestartPrompt, setShowRestartPrompt] = useState(false);
  const [portInput, setPortInput] = useState(String(configuredPort));
  const [webServerPort, setWebServerPort] = useState<number>(0);
  const [lanIp, setLanIp] = useState<string | null>(null);

  useEffect(() => {
    setPortInput(String(configuredPort));
  }, [configuredPort]);

  useEffect(() => {
    const loadWebServerInfo = async () => {
      if (isTauri()) {
        try {
          const { invoke } = await import('@tauri-apps/api/core');
          const [port, localIp] = await Promise.all([
            invoke<number>('get_web_server_port'),
            invoke<string | null>('get_local_lan_ip'),
          ]);
          setWebServerPort(port);
          setLanIp(localIp);
        } catch {}
      } else {
        const port = parseInt(window.location.port, 10);
        if (port) setWebServerPort(port);
      }
    };
    void loadWebServerInfo();
  }, []);

  const listeningAddress = (() => {
    if (window.location.host && !isTauri()) {
      return window.location.origin;
    }
    if (!webServerPort) return null;
    const host = allowLanAccess ? lanIp || '127.0.0.1' : '127.0.0.1';
    return `http://${host}:${webServerPort}`;
  })();

  const configuredAddress = (() => {
    if (listeningAddress || !configuredPort) return null;
    const host = allowLanAccess ? lanIp || '127.0.0.1' : '127.0.0.1';
    return `http://${host}:${configuredPort}`;
  })();

  const handleLanAccessToggle = useCallback(
    (v: boolean) => {
      setAllowLanAccess(v);
      if (isTauri()) setShowRestartPrompt(true);
    },
    [setAllowLanAccess],
  );

  const handleWebServerToggle = useCallback(
    (v: boolean) => {
      setWebServerEnabled(v);
      if (isTauri()) setShowRestartPrompt(true);
    },
    [setWebServerEnabled],
  );

  const handlePortBlur = useCallback(() => {
    const parsed = parseInt(portInput, 10);
    if (!Number.isFinite(parsed) || parsed < 1 || parsed > 65535) {
      setPortInput(String(configuredPort));
      return;
    }
    if (parsed !== configuredPort) {
      setConfiguredPort(parsed);
      if (isTauri()) setShowRestartPrompt(true);
    }
  }, [portInput, configuredPort, setConfiguredPort]);

  const handleRestart = useCallback(async () => {
    try {
      const { restartApp } = await import('@/services/updateService.ts');
      await restartApp();
    } catch (err) {
      loggers.ui.error('重启失败:', err);
    }
  }, []);

  const handleOpenWebServer = useCallback(async () => {
    if (!listeningAddress) return;
    if (isTauri()) {
      const { openUrl } = await import('@tauri-apps/plugin-opener');
      await openUrl(listeningAddress);
    } else {
      window.open(listeningAddress, '_blank');
    }
  }, [listeningAddress]);

  return (
    <section id="section-webserver" className="scroll-mt-4">
      {!compact && (
        <h2 className="text-[15px] font-semibold text-text-primary pb-1">
          {t('webserver.title')}
        </h2>
      )}
      <div className="py-2.5 border-b border-border space-y-2.5">
        <div className="flex items-center justify-between gap-3">
          <div className="flex-1 min-w-0">
            <div className="mp-s-label">{t('webserver.enabled')}</div>
            <div className="mp-s-desc flex flex-wrap items-center gap-1.5">
              {listeningAddress ? (
                <>
                  <button
                    type="button"
                    onClick={handleOpenWebServer}
                    className="inline-flex items-center gap-1 font-mono text-accent hover:underline"
                  >
                    <span>{listeningAddress}</span>
                    <ExternalLink className="w-3 h-3" />
                  </button>
                  <span>·</span>
                </>
              ) : configuredAddress ? (
                <>
                  <span className="font-mono text-text-muted">{configuredAddress}</span>
                  <span>·</span>
                </>
              ) : null}
              <span>{t('webserver.restartHintShort', '修改端口或启停后需重启生效')}</span>
            </div>
          </div>

          <div className="mp-s-ctrl shrink-0">
            <input
              type="number"
              min={1}
              max={65535}
              value={portInput}
              aria-label={t('webserver.port')}
              onChange={(e) => setPortInput(e.target.value)}
              onBlur={handlePortBlur}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
              }}
              className="mp-input !h-8 w-20 font-mono text-right tabular-nums"
            />
            <span className="inline-flex items-center gap-1.5 text-xs text-text-secondary pl-1">
              <span>局域网</span>
              <SwitchButton value={allowLanAccess} onChange={handleLanAccessToggle} />
            </span>
            <span className="inline-flex items-center gap-1.5 text-xs text-text-secondary pl-1">
              <span>启用</span>
              <SwitchButton value={webServerEnabled} onChange={handleWebServerToggle} />
            </span>
          </div>
        </div>

        {showRestartPrompt && (
          <div className="flex items-center justify-between gap-3 rounded-[8px] border border-border bg-bg-panel px-3 py-2 text-xs">
            <span className="text-text-secondary">{t('webserver.restartMessage')}</span>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setShowRestartPrompt(false)}
                className="mp-btn mp-btn-sm mp-btn-ghost !h-7"
              >
                {t('webserver.restartLater')}
              </button>
              <button
                type="button"
                onClick={handleRestart}
                className="mp-btn mp-btn-sm mp-btn-primary !h-7"
              >
                {t('webserver.restartNow')}
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
