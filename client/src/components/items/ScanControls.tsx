import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { Play, RefreshCw, Square, type LucideIcon } from 'lucide-react';
import type { RunProgress } from '@/runs';
import { Button } from '@/components/ui/Button';
import { DialogFrame } from '@/components/ui/DialogFrame';

/** 从游戏扫描的按钮和窗口（「扫描背包」「扫描喜好」共用）：开始、停止和日志。`children` 是窗口里自己的内容 */
export function ScanControls({ name, texts, icon: Icon, progress, onOpen, onStart, onResume, onStop, children }: {
  /** 测试用的标记前缀 */
  name: string;
  /** 界面文字所在的一段，里面有 trigger、running、tip、title、instructions、start */
  texts: string;
  icon: LucideIcon;
  progress: RunProgress;
  onOpen?: () => void;
  onStart: () => Promise<void>;
  /** 这个页面打开以前就开始了的，接着显示 */
  onResume: () => Promise<void>;
  onStop: () => void;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const { busy, stopping, lines } = progress;
  useEffect(() => void onResume(), [onResume]);
  const label = t(`${texts}.${busy ? 'running' : 'trigger'}`);
  return (
    <>
      <Button
        variant="quiet"
        data-testid={`${name}-trigger`}
        className={clsx(busy && '!text-accent')}
        tooltip={t(`${texts}.tip`)}
        ariaLabel={label}
        icon={busy
          ? <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
          : <Icon className="w-3.5 h-3.5 shrink-0 text-accent" />}
        collapseLabel
        onClick={() => {
          onOpen?.();
          setOpen(true);
        }}
      >
        {label}
      </Button>

      <DialogFrame
        open={open}
        onClose={() => setOpen(false)}
        title={t(`${texts}.title`)}
        description={t(`${texts}.instructions`)}
        width={520}
        closeLabel={t('common.close')}
        testId={`${name}-dialog`}
        footer={
          <div className="flex items-center justify-end gap-2 w-full">
            {busy ? (
              <button
                type="button"
                className="mp-btn mp-btn-sm border-error/40 text-error hover:bg-error/10"
                disabled={stopping}
                onClick={onStop}
              >
                <Square className="w-3.5 h-3.5" />
                <span>{t(stopping ? 'album.stopping' : 'album.stop')}</span>
              </button>
            ) : (
              <button type="button" data-testid={`${name}-start`} className="mp-btn mp-btn-sm mp-btn-primary" onClick={() => void onStart()}>
                <Play className="w-3.5 h-3.5" />
                <span>{t(`${texts}.start`)}</span>
              </button>
            )}
            <button type="button" className="mp-btn mp-btn-sm" onClick={() => setOpen(false)}>{t('common.close')}</button>
          </div>
        }
      >
        <div className="space-y-4 text-xs text-text-primary">
          {children}
          <span className="sr-only" aria-live="polite">{lines[lines.length - 1] ?? ''}</span>
          {lines.length > 0 && (
            <div className="space-y-1.5">
              <div className="font-medium text-text-secondary">{t('album.logs')}</div>
              <pre className="max-h-32 overflow-auto rounded-md border border-border bg-bg-canvas p-2.5 font-mono text-caption leading-5 text-text-secondary whitespace-pre-wrap break-words" data-scan-log>
                {[...lines].reverse().join('\n')}
              </pre>
            </div>
          )}
        </div>
      </DialogFrame>
    </>
  );
}
