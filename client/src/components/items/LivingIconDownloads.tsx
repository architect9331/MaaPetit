import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CheckCircle2, Download, RefreshCw, Square } from 'lucide-react';
import {
  downloadLivingIcons,
  fetchLivingIcons,
  stopLivingIcons,
  type LivingIcons,
  type LivingIconSource,
} from '@/services/livingIconService';
import { loggers } from '@/utils/logger';
import { notifyToast } from '@/utils/notifyToast';

const POLL_MS = 1000;

const isReady = ({ pack, saved, total }: LivingIcons) => pack === 'current' || saved >= total;
/** 原图逐张下载，总大小事先不知道，这是 2026-12 的大小 */
const WIKI_MEGABYTES = 120;

/** 扫描窗口里的「图标」一栏：缺图标时给两个下载来源，下载时显示进度，下完说一声；本来就齐全时不显示 */
export function LivingIconDownloads() {
  const { t } = useTranslation();
  const [icons, setIcons] = useState<LivingIcons | null>(null);
  const [round, setRound] = useState(0);
  const [sending, setSending] = useState(false);
  /** 上次知道的是正在下载，或者刚开始下载：读不到状态时接着问，不能停在「正在下载」 */
  const running = useRef(false);
  const [lacking, setLacking] = useState(false);

  useEffect(() => {
    let left = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = async () => {
      try {
        const next = await fetchLivingIcons();
        if (left) return;
        setIcons(next);
        if (!isReady(next)) setLacking(true);
        running.current = next.downloading !== null;
      } catch (error) {
        loggers.app.warn('读取图标下载状态失败:', error);
      }
      if (running.current && !left) timer = setTimeout(() => void look(), POLL_MS);
    };
    void look();
    return () => {
      left = true;
      clearTimeout(timer);
    };
  }, [round]);

  const act = async (action: () => Promise<void>) => {
    setSending(true);
    try {
      await action();
      running.current = true;
    } catch (error) {
      loggers.app.warn('图标下载操作失败:', error);
      notifyToast('error', t('bag.icons.actionFailed'));
    }
    setSending(false);
    setRound((value) => value + 1);
  };

  if (!icons || !lacking) return null;
  const { pack, saved, total, downloading, failed } = icons;
  const ready = isReady(icons);
  const sources: { source: LivingIconSource; label: string }[] = [
    { source: 'repository', label: t('bag.icons.fromRepository', { size: (icons.packBytes / 1e6).toFixed(1) }) },
    { source: 'wiki', label: t('bag.icons.fromWiki', { size: WIKI_MEGABYTES }) },
  ];

  const state = () => {
    if (downloading === 'wiki') return t('bag.icons.downloadingWiki', { saved, total });
    if (downloading) return t('bag.icons.downloading');
    if (ready) return t('bag.icons.ready');
    if (pack === 'outdated') return t('bag.icons.outdated');
    return t('bag.icons.missing');
  };

  return (
    <div className="space-y-1.5" data-living-icons={downloading ?? (ready ? 'ready' : pack)}>
      <div className="font-medium text-text-secondary">{t('bag.icons.title')}</div>
      <div className="flex items-start gap-2 text-text-secondary" aria-live="polite">
        {downloading
          ? <RefreshCw className="mt-0.5 w-3.5 h-3.5 shrink-0 animate-spin text-accent" />
          : ready && <CheckCircle2 className="mt-0.5 w-3.5 h-3.5 shrink-0 text-success" />}
        <p className="leading-relaxed tabular-nums">{state()}</p>
      </div>
      {!downloading && !ready && failed && (
        <p className="text-warning" data-living-icons-failed={failed}>
          {failed === 'wiki' ? t('bag.icons.failedWiki', { count: total - saved }) : t('bag.icons.failed')}
        </p>
      )}
      {downloading ? (
        <button type="button" className="mp-btn mp-btn-sm" disabled={sending} onClick={() => void act(stopLivingIcons)}>
          <Square className="w-3.5 h-3.5" />
          <span>{t('bag.icons.stop')}</span>
        </button>
      ) : !ready && (
        <div className="flex flex-wrap gap-2">
          {sources.map(({ source, label }) => (
            <button key={source} type="button" className="mp-btn mp-btn-sm" disabled={sending}
              onClick={() => void act(() => downloadLivingIcons(source))}>
              <Download className="w-3.5 h-3.5" />
              <span>{label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
