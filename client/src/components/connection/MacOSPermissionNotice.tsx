import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Loader2, ShieldAlert } from 'lucide-react';
import { maaService, type MacOSPermissions } from '@/services/maaService';

export function MacOSPermissionNotice({ disabled, onReady }: {
  disabled: boolean;
  onReady: () => void;
}) {
  const { t } = useTranslation();
  const [permissions, setPermissions] = useState<MacOSPermissions | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [requested, setRequested] = useState(false);

  const refresh = useCallback(async () => {
    try {
      setPermissions(await maaService.getMacOSPermissions());
      setError(null);
    } catch (e) {
      setError(String(e));
    }
  }, []);

  const granted = !!permissions?.screen_capture && !!permissions?.accessibility;
  useEffect(() => {
    void refresh();
    if (granted) return;
    const timer = window.setInterval(() => void refresh(), 2000);
    window.addEventListener('focus', refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
    };
  }, [refresh, granted]);

  useEffect(() => {
    if (requested && granted && !disabled) {
      setRequested(false);
      onReady();
    }
  }, [requested, granted, disabled, onReady]);

  const request = async (settings?: 'ScreenCapture' | 'Accessibility') => {
    setBusy(true);
    setError(null);
    setRequested(true);
    try {
      setPermissions(await maaService.requestMacOSPermissions(settings));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  if (granted) return null;
  if (!permissions && !error) return null;

  return (
    <div className="mx-3 mb-2 space-y-2 rounded-lg bg-warning/10 p-2.5 text-xs" role="status">
      <p className="flex items-center gap-2 text-warning">
        <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
        {t('controller.macosPermissionsHint')}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {([
          ['ScreenCapture', 'screen_capture', 'macosScreenCapture'],
          ['Accessibility', 'accessibility', 'macosAccessibility'],
        ] as const).map(([settings, key, label]) => (
          <button key={key} disabled={busy || disabled || permissions?.[key]}
            onClick={() => void request(settings)}
            className="flex items-center gap-1 rounded border border-border px-2 py-1 disabled:opacity-50 hover:bg-bg-hover">
            {permissions?.[key] && <Check className="h-3 w-3" />}
            {t(`controller.${label}`)}
          </button>
        ))}
        <button disabled={busy || disabled} onClick={() => void request()}
          className="flex items-center gap-1 rounded bg-accent px-2 py-1 text-on-accent disabled:opacity-50">
          {busy && <Loader2 className="h-3 w-3 animate-spin" />}
          {t('controller.macosGrantPermissions')}
        </button>
      </div>
      {error && <p className="text-error">{error}</p>}
    </div>
  );
}
