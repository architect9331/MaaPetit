import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { ImagePlus } from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { parseMarketImage, computeSlotRois, isFatalMarketImageIssue, isMarketDropTarget, shouldRunRefinement, isStaleRequest, type OcrBoxDto } from '@/services/marketImageParse';
import { openExternalUrl } from './aggregatorUtils';
import { buttonClass } from './AggregatorDialog';
import { isTauri } from '@/utils/paths';
import { shopNamesFromPayload, vegetableRowsFromPayload, type MarketImportIdentity, type MarketImportVegRow } from '@/services/marketImport';

// Elevated WebView2 cannot use HTML file inputs (tileArtDesktop.ts) and Tauri
// swallows DOM drops, so the button only opens the market page and the picture
// arrives via native onDragDropEvent / paste onto the input area.
const MARKET_CN_URL = 'https://act.mihoyo.com/planet/event/e20261204market-r3pqf8/index.html?game_biz=hyg_cn';

function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

interface MarketImageOcrResponse {
  width: number;
  height: number;
  boxes: OcrBoxDto[];
  slots: OcrBoxDto[][];
}

export function MarketImageImport({ channel, disabled, generation, onBusyChange, onNames, onRows }: {
  channel: 'shop' | 'vegetable_price';
  disabled?: boolean;
  generation: number;
  onBusyChange?: (busy: boolean) => void;
  onNames?: (names: string[], identity: MarketImportIdentity) => void;
  onRows?: (rows: MarketImportVegRow[], identity: MarketImportIdentity) => void;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const lockRef = useRef(false);
  const disposedRef = useRef(false);
  const generationRef = useRef(generation);
  useEffect(() => { generationRef.current = generation; }, [generation]);
  // StrictMode remounts must not leave the component permanently disposed.
  useEffect(() => {
    disposedRef.current = false;
    return () => { disposedRef.current = true; };
  }, []);
  useEffect(() => { onBusyChange?.(busy); }, [busy, onBusyChange]);
  // Desktop only: the LAN web client has no route for this import, and native
  // drop events require the Tauri webview.
  const desktop = isTauri();

  const handleFile = useCallback(async (file: File) => {
    if (lockRef.current) return;
    if (!/image\/(png|jpeg)/.test(file.type)) { toast.error(t('aggregator.marketImage.unsupportedType')); return; }
    if (file.size > 16 * 1024 * 1024) { toast.error(t('aggregator.marketImage.tooLarge')); return; }
    lockRef.current = true; setBusy(true);
    const gen = generationRef.current;
    const stale = () => disposedRef.current || isStaleRequest(gen, generationRef.current);
    try {
      const b64 = toBase64(await file.arrayBuffer());
      if (stale()) return;
      const full = await invoke<MarketImageOcrResponse>('aggregator_market_image_ocr', { imageB64: b64, rois: null });
      if (stale()) return;
      let result = parseMarketImage(full.boxes, [], channel, full.width);
      const rois = computeSlotRois(full.boxes, channel, full.width);
      if (rois.length && shouldRunRefinement(result.issues)) {
        const refined = await invoke<MarketImageOcrResponse>('aggregator_market_image_ocr', { imageB64: b64, rois });
        if (stale()) return;
        result = parseMarketImage(full.boxes, refined.slots, channel, full.width);
      }
      const fatal = result.issues.find(i => isFatalMarketImageIssue(i.code));
      if (!result.payload || fatal) {
        if (fatal?.code === 'type_mismatch') {
          toast.error(t('aggregator.marketImage.type_mismatch', { expected: t(`aggregator.channels.${channel}`) }));
        } else {
          toast.error(t(`aggregator.marketImage.${fatal?.code ?? 'no_data'}`));
        }
        return;
      }
      if (result.issues.some(i => i.code === 'expired_hint')) toast.warning(t('aggregator.marketImage.expired'));
      if (result.issues.some(i => i.code === 'truncated')) toast.warning(t('aggregator.marketImage.truncated'));
      if (stale()) return;
      const id = result.payload.identity;
      // Single validation source: names/rows pass the same kernel helpers the
      // publish flow uses; rejected entries never reach the form.
      if (channel === 'shop') {
        const { names, rejected } = shopNamesFromPayload(result.payload);
        if (rejected.length) toast.warning(t('aggregator.marketImage.rejected', { count: rejected.length }));
        if (!names.length) { toast.error(t('aggregator.marketImage.no_data')); return; }
        onNames?.(names, id);
      } else {
        const { rows, rejected } = vegetableRowsFromPayload(result.payload);
        if (rejected.length) toast.warning(t('aggregator.marketImage.rejected', { count: rejected.length }));
        if (!rows.length) { toast.error(t('aggregator.marketImage.no_data')); return; }
        onRows?.(rows, id);
      }
    } catch (err) {
      const message = String(err);
      toast.error(t(/too large|dimensions too large/i.test(message)
        ? 'aggregator.marketImage.tooLarge'
        : 'aggregator.marketImage.ocrFailed'));
    } finally { lockRef.current = false; setBusy(false); }
  }, [channel, t, onNames, onRows]);

  useEffect(() => {
    if (!desktop) return;
    let disposed = false;
    let unlistenDragDrop: (() => void) | undefined;
    const paste = (e: ClipboardEvent) => {
      if (disposed || e.defaultPrevented || disabled) return;
      const file = Array.from(e.clipboardData?.files ?? []).find(f => /image\/(png|jpeg)/.test(f.type));
      if (file) { e.preventDefault(); void handleFile(file); }
    };
    document.addEventListener('paste', paste);
    // Native drops report physical pixels; never accept paths from the DOM (mirrors useDesignFiles).
    void import('@tauri-apps/api/webview').then(({ getCurrentWebview }) =>
      getCurrentWebview().onDragDropEvent(({ payload }) => {
        if (disposed || disabled || payload.type !== 'drop' || !payload.paths[0]) return;
        const el = document.elementFromPoint(payload.position.x / window.devicePixelRatio, payload.position.y / window.devicePixelRatio);
        if (!isMarketDropTarget(el, channel)) return;
        const path = payload.paths[0];
        void import('@/utils/tileArtDesktop').then(({ readDrop }) => readDrop(path, 'image'))
          .then(file => { if (!disposed) void handleFile(file); })
          .catch(err => toast.error(t(err instanceof Error && err.message === 'size'
            ? 'aggregator.marketImage.tooLarge'
            : 'aggregator.marketImage.unsupportedType')));
      })
    ).then(stop => { if (disposed) stop(); else unlistenDragDrop = stop; }).catch(() => {});
    return () => {
      disposed = true;
      document.removeEventListener('paste', paste);
      unlistenDragDrop?.();
    };
  }, [desktop, disabled, channel, handleFile, t]);

  if (!desktop) return null;
  return (
    <div className="space-y-1">
      <button type="button" disabled={disabled || busy} className={`${buttonClass} mp-btn-sm`} onClick={() => void openExternalUrl(MARKET_CN_URL)}>
        <ImagePlus size={15} />{t(busy ? 'common.loading' : 'aggregator.marketImage.read')}
      </button>
      <p className="text-xs text-text-muted">{t('aggregator.marketImage.dropHint')}</p>
    </div>
  );
}
