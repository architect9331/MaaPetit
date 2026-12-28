import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { ClipboardPaste } from 'lucide-react';
import {
  parseMarketBridgePayload, shopNamesFromPayload, vegetableRowsFromPayload, marketBridgeExpired,
  type MarketBridgeIdentity, type MarketBridgeVegRow,
} from '@/services/marketBridge';
import { buttonClass, inputClass } from './AggregatorDialog';

export function MarketBridgeImport({ mode, disabled, onNames, onRows }: {
  mode: 'shop' | 'vegetable_price';
  disabled?: boolean;
  onNames?: (names: string[], identity: MarketBridgeIdentity) => void;
  onRows?: (rows: MarketBridgeVegRow[], identity: MarketBridgeIdentity) => void;
}) {
  const { t } = useTranslation();
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const busyRef = useRef(false);

  const apply = (raw: string) => {
    const { payload, issues } = parseMarketBridgePayload(raw);
    const fatal = issues.find(i => i.code !== 'truncated');
    if (!payload || fatal) {
      toast.error(t(`aggregator.marketBridge.errors.${(fatal ?? issues[0]).code}`));
      return;
    }
    if (issues.some(i => i.code === 'truncated')) toast.warning(t('aggregator.marketBridge.errors.truncated'));
    const expired = marketBridgeExpired(payload);
    if ((mode === 'shop' && expired.shop) || (mode === 'vegetable_price' && expired.vegetables)) {
      toast.warning(t('aggregator.marketBridge.expired'));
    }
    if (mode === 'shop') {
      const { names, rejected } = shopNamesFromPayload(payload);
      if (rejected.length) toast.warning(t('aggregator.marketBridge.rejected', { count: rejected.length }));
      if (!names.length) { toast.error(t('aggregator.marketBridge.errors.empty_data')); return; }
      onNames?.(names, payload.identity);
    } else {
      const { rows, rejected } = vegetableRowsFromPayload(payload);
      if (rejected.length) toast.warning(t('aggregator.marketBridge.rejected', { count: rejected.length }));
      if (!rows.length) { toast.error(t('aggregator.marketBridge.errors.empty_data')); return; }
      onRows?.(rows, payload.identity);
    }
    setPasteOpen(false);
    setPasteText('');
  };

  const fromClipboard = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    try {
      const raw = await navigator.clipboard.readText();
      if (!raw.trim()) {
        setPasteOpen(true);
        toast.info(t('aggregator.marketBridge.clipboardFailed'));
        return;
      }
      apply(raw);
    } catch {
      setPasteOpen(true);
      toast.info(t('aggregator.marketBridge.clipboardFailed'));
    } finally {
      busyRef.current = false;
    }
  };

  return (
    <div className="space-y-2">
      <button type="button" disabled={disabled} className={`${buttonClass} mp-btn-sm`} onClick={() => void fromClipboard()}>
        <ClipboardPaste size={15} />{t('aggregator.marketBridge.import')}
      </button>
      {pasteOpen && (
        <div className="space-y-2">
          <textarea
            className={`${inputClass} block min-h-20 resize-y`}
            value={pasteText}
            onChange={e => setPasteText(e.target.value)}
            placeholder={t('aggregator.marketBridge.pastePlaceholder')}
          />
          <button type="button" className={`${buttonClass} mp-btn-sm`} disabled={!pasteText.trim()} onClick={() => apply(pasteText)}>
            {t('aggregator.marketBridge.pasteConfirm')}
          </button>
        </div>
      )}
    </div>
  );
}
