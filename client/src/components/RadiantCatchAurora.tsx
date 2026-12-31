import { invoke } from '@tauri-apps/api/core';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';

import { subscribeRadiantCatch } from '@/services/radiantCatchEventService';
import { useAppStore } from '@/stores/appStore';
import { loggers } from '@/utils/logger';
import { isTauri } from '@/utils/paths';
import { radiantCatchPlaceKey } from '@/utils/radiantCatchEvent';

export function RadiantCatchAurora() {
  const { t } = useTranslation();
  const [pulseKey, setPulseKey] = useState<number | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    return subscribeRadiantCatch(({ instance_id, data }) => {
      const showFallback = () => {
        if (document.visibilityState !== 'visible') return;
        setPulseKey(current => (current ?? 0) + 1);
        if (timerRef.current) clearTimeout(timerRef.current);
        timerRef.current = setTimeout(() => {
          setPulseKey(null);
          timerRef.current = null;
        }, 8_400);
      };
      if (!isTauri()) {
        showFallback();
        return;
      }
      const { delivery } = useAppStore.getState().externalNotification;
      const place = t(radiantCatchPlaceKey(data));
      const cast = data.cast_index == null ? '' : t('radiantCatch.cast', { n: data.cast_index });
      const name = data.fish_name?.trim();
      const title = name ? `${t('stats.fishing.radiant.badge')} · ${name}` : t('radiantCatch.fallbackFish');
      void invoke<boolean>('show_radiant_catch', {
        instanceId: instance_id,
        whale: delivery.radiantWhale === true,
        fish: name && Array.from(title).length > 40 ? name : title,
        detail: [place, cast].filter(Boolean).join(' · '),
      }).then(played => {
        if (!played) showFallback();
      }).catch(error => {
        loggers.app.warn('[radiant-catch] Effect skipped', error);
        showFallback();
      });
    });
  }, [t]);
  useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current); }, []);
  if (pulseKey === null) return null;
  return createPortal(
    <div key={pulseKey} className="radiant-catch-aurora-layer" data-testid="radiant-catch-aurora" aria-hidden="true" />,
    document.body,
  );
}
