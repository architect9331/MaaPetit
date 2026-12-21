import { useState, useEffect, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { loggers } from '@/utils/logger';
import { getApiBase } from '@/utils/backendApi';
import { isTauri } from '@/utils/windowUtils';
import type { AppBindings } from './useAppBindings';

const log = loggers.app;

export function useBackgroundBlobUrl(bindings: AppBindings) {
  const { backgroundImage } = bindings;
  const [backgroundImageDataUrl, setBackgroundImageDataUrl] = useState<string | undefined>(
    undefined,
  );
  const blobUrlRef = useRef<string | undefined>(undefined);

  // 转换背景图片为 Blob URL
  useEffect(() => {
    if (!backgroundImage) {
      // 无背景图：清理旧 blob URL
      if (blobUrlRef.current) {
        URL.revokeObjectURL(blobUrlRef.current);
        blobUrlRef.current = undefined;
      }
      setBackgroundImageDataUrl(undefined);
      return;
    }

    const request = new AbortController();
    const loadBackgroundImage = async () => {
      try {
        let fileData: Uint8Array;
        let ext: string;

        if (isTauri()) {
          const { readFile } = await import('@tauri-apps/plugin-fs');
          fileData = /^[a-f0-9]{64}\.\w+$/i.test(backgroundImage)
            ? new Uint8Array(await invoke<ArrayBuffer>('read_background', { name: backgroundImage }))
            : await readFile(backgroundImage);
          ext = backgroundImage.split('.').pop()?.toLowerCase() || 'png';
        } else {
          const suffix = /^[a-f0-9]{64}\.\w+$/i.test(backgroundImage) ? `?name=${backgroundImage}` : '';
          const resp = await fetch(`${getApiBase()}/background-image${suffix}`, {
            signal: request.signal,
          });
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
          const buffer = await resp.arrayBuffer();
          fileData = new Uint8Array(buffer);
          const ct = resp.headers.get('content-type') || 'image/png';
          ext = ct.split('/').pop()?.split(';')[0] || 'png';
        }

        if (request.signal.aborted) return;

        const mimeMap: Record<string, string> = {
          png: 'image/png',
          jpg: 'image/jpeg',
          jpeg: 'image/jpeg',
          webp: 'image/webp',
          gif: 'image/gif',
        };
        const mimeType = mimeMap[ext] || 'image/png';

        const arrayBuffer = new ArrayBuffer(fileData.byteLength);
        new Uint8Array(arrayBuffer).set(fileData);
        const blob = new Blob([arrayBuffer], { type: mimeType });
        const blobUrl = URL.createObjectURL(blob);

        if (blobUrlRef.current) {
          URL.revokeObjectURL(blobUrlRef.current);
        }
        blobUrlRef.current = blobUrl;
        setBackgroundImageDataUrl(blobUrl);
      } catch (err) {
        if (!request.signal.aborted) {
          log.warn('Failed to load background image:', err);
          setBackgroundImageDataUrl(undefined);
        }
      }
    };

    loadBackgroundImage();

    return () => {
      request.abort();
      if (blobUrlRef.current) {
        URL.revokeObjectURL(blobUrlRef.current);
        blobUrlRef.current = undefined;
      }
    };
  }, [backgroundImage]);
  const onBackgroundError = (url: string) => {
    if (blobUrlRef.current !== url) return;
    URL.revokeObjectURL(url);
    blobUrlRef.current = undefined;
    setBackgroundImageDataUrl(undefined);
  };

  return { backgroundImageDataUrl, onBackgroundError };
}
