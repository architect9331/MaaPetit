import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { ImagePlus } from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { parseMarketImage, computeSlotRois, isFatalMarketImageIssue, type OcrBoxDto } from '@/services/marketImageParse';
import { type MarketImportIdentity, type MarketImportVegRow } from '@/services/marketImport';
import { buttonClass } from './AggregatorDialog';

const MAX_BYTES = 16 * 1024 * 1024;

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

export function MarketImageImport({ channel, disabled, onNames, onRows }: {
  channel: 'shop' | 'vegetable_price';
  disabled?: boolean;
  onNames?: (names: string[], identity: MarketImportIdentity) => void;
  onRows?: (rows: MarketImportVegRow[], identity: MarketImportIdentity) => void;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const lockRef = useRef(false);

  const handleFile = useCallback(async (file: File) => {
    if (lockRef.current) return;
    if (!/image\/(png|jpeg)/.test(file.type)) { toast.error(t('aggregator.marketImage.unsupportedType')); return; }
    if (file.size > MAX_BYTES) { toast.error(t('aggregator.marketImage.tooLarge')); return; }
    lockRef.current = true; setBusy(true);
    try {
      const b64 = toBase64(await file.arrayBuffer());
      const full = await invoke<MarketImageOcrResponse>('aggregator_market_image_ocr', { imageB64: b64, rois: null });
      let result = parseMarketImage(full.boxes, [], channel, full.width);
      const rois = computeSlotRois(full.boxes, channel, full.width);
      if (rois.length && !result.issues.some(i => isFatalMarketImageIssue(i.code))) {
        const refined = await invoke<MarketImageOcrResponse>('aggregator_market_image_ocr', { imageB64: b64, rois });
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
      const id = result.payload.identity;
      if (channel === 'shop') onNames?.(result.payload.shop.items.map(i => i.name), id);
      else onRows?.(result.payload.vegetables.items.map(i => ({ cropName: i.crop, price: String(i.price), pct: i.pct })), id);
    } catch {
      toast.error(t('aggregator.marketImage.ocrFailed'));
    } finally { lockRef.current = false; setBusy(false); }
  }, [channel, t, onNames, onRows]);

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const file = Array.from(e.clipboardData?.files ?? []).find(f => /image\/(png|jpeg)/.test(f.type));
      if (file) { e.preventDefault(); void handleFile(file); }
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, [handleFile]);

  return (
    <div
      className={`space-y-2 rounded-md border border-dashed p-2 ${dragOver ? 'border-accent' : 'border-border'}`}
      onDragOver={e => { e.preventDefault(); setDragOver(true); }}
      onDragLeave={() => setDragOver(false)}
      onDrop={e => { e.preventDefault(); setDragOver(false); const f = e.dataTransfer.files[0]; if (f) void handleFile(f); }}
    >
      <input ref={inputRef} type="file" accept="image/png,image/jpeg" className="hidden"
        onChange={e => { const f = e.target.files?.[0]; if (f) void handleFile(f); e.target.value = ''; }} />
      <button type="button" disabled={disabled || busy} className={`${buttonClass} mp-btn-sm`} onClick={() => inputRef.current?.click()}>
        <ImagePlus size={15} />{t(busy ? 'common.loading' : 'aggregator.marketImage.read')}
      </button>
      <p className="text-xs text-text-muted">{t('aggregator.marketImage.dropHint')}</p>
    </div>
  );
}
