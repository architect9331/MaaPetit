import { useLayoutEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { detectPlatform, isTauri } from '@/utils/paths';
import { pickDrawing, readDrop, saveDrawing } from '@/utils/tileArtDesktop';

const root = import.meta.env.BASE_URL;

// The sandbox cannot inherit CSS custom properties from the shell.
const palette = [
  'color-bg-canvas', 'color-bg-elevated', 'mxu-bg-elevated', 'color-bg-hover',
  'color-text-primary', 'color-text-secondary', 'color-text-muted', 'color-border',
  'color-border-strong', 'color-switch-off', 'color-accent', 'color-accent-text',
  'color-accent-light', 'color-cta-bg', 'color-cta-hover', 'color-cta-text',
  'color-cta-hover-text', 'mp-card-shadow', 'shadow-md',
];

export default function TileArtPage({ open }: { open: boolean }) {
  const { t } = useTranslation();
  const iframe = useRef<HTMLIFrameElement>(null);
  const caption = useRef<HTMLDivElement>(null);
  const drag = useRef<HTMLDivElement>(null);
  const desktop = isTauri();

  useLayoutEffect(() => {
    const frame = iframe.current!;
    let disposed = false;
    let saving = false;
    let picking = false;
    let importId = 0;
    let zone: DOMRect | undefined;
    const send = (message: object) => {
      if (!disposed) frame.contentWindow?.postMessage(message, '*');
    };
    const sync = () => {
      const style = getComputedStyle(frame);
      send({
        type: 'tile-art:layout',
        dark: document.documentElement.classList.contains('dark'),
        palette: Object.fromEntries(palette.map(key => [key, style.getPropertyValue('--' + key)])),
        right: caption.current?.offsetWidth ?? 0,
        height: caption.current?.offsetHeight ?? 0,
      });
    };
    const receiveFile = async (pending: Promise<File | null>) => {
      const id = ++importId;
      try {
        const file = await pending;
        if (id === importId && file) send({ type: 'tile-art:drop-file', file });
      } catch {
        if (id === importId) send({ type: 'tile-art:drop-error' });
      }
    };
    // An opaque-origin iframe cannot sample a normal URL on a canvas.
    // Share the existing local icon as a Blob, keeping the sandbox intact.
    const start = () => {
      sync();
      if (desktop && detectPlatform() === 'windows') {
        void import('@tauri-apps/api/core')
          .then(({ invoke }) => invoke<boolean>('is_elevated'))
          .then(elevated => send({ type: 'tile-art:privileges', elevated }))
          .catch(() => { /* The picker works even if the drag hint is unavailable. */ });
      }
      void fetch(root + 'favicon.png')
        .then(response => response.ok ? response.blob() : null)
        .then(blob => send({ type: 'tile-art:example', blob }))
        .catch(() => send({ type: 'tile-art:example', blob: null }));
    };
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frame.contentWindow || !desktop) return;
      const data = event.data;
      switch (data?.type) {
        case 'tile-art:drop-zone': {
          const rect = data.rect;
          zone = rect && [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) ? rect : undefined;
          if (drag.current && Number.isFinite(data.width) && Number.isFinite(data.height)) {
            drag.current.style.width = Math.max(0, Math.min(frame.clientWidth, data.width)) + 'px';
            drag.current.style.height = Math.max(0, Math.min(96, data.height)) + 'px';
          }
          break;
        }
        case 'tile-art:pick':
          if (picking || !frame.getClientRects().length || (data.kind !== 'image' && data.kind !== 'csv')) return;
          picking = true;
          void receiveFile(pickDrawing(data.kind)).finally(() => { picking = false; });
          break;
        case 'tile-art:save':
          if (saving) return;
          saving = true;
          void saveDrawing(data.name, data.blob)
            .then(saved => send({ type: 'tile-art:saved', saved }))
            .catch(() => send({ type: 'tile-art:save-error' }))
            .finally(() => { saving = false; });
          break;
      }
    };
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, { attributeFilter: ['class', 'style'] });
    // Wallpaper mode toggles on the shell without changing the root theme.
    for (let node = frame.parentElement; node && node !== document.body; node = node.parentElement) {
      observer.observe(node, { attributeFilter: ['class'] });
    }
    const resize = new ResizeObserver(sync);
    resize.observe(frame);
    if (caption.current) resize.observe(caption.current);
    window.addEventListener('message', onMessage);
    frame.addEventListener('load', start);

    const listener = desktop && import('@tauri-apps/api/webview').then(({ getCurrentWebview }) =>
      getCurrentWebview().onDragDropEvent(({ payload }) => {
        if (disposed || !frame.getClientRects().length) return;
        if (payload.type === 'leave' || !zone) {
          send({ type: 'tile-art:drop-active', active: false });
          return;
        }
        const outer = frame.getBoundingClientRect();
        const x = payload.position.x / window.devicePixelRatio;
        const y = payload.position.y / window.devicePixelRatio;
        const inside = document.elementFromPoint(x, y) === frame
          && x >= outer.left + zone.x && x < outer.left + zone.x + zone.width
          && y >= outer.top + zone.y && y < outer.top + zone.y + zone.height;
        send({ type: 'tile-art:drop-active', active: inside && payload.type !== 'drop' });
        if (!inside || payload.type !== 'drop' || !payload.paths[0]) return;
        if (!picking) void receiveFile(readDrop(payload.paths[0]));
      })).catch(() => send({ type: 'tile-art:drop-error' }));
    return () => {
      disposed = true;
      observer.disconnect();
      resize.disconnect();
      window.removeEventListener('message', onMessage);
      frame.removeEventListener('load', start);
      if (listener) void listener.then(stop => stop?.());
    };
  }, [desktop]);

  return (
    <div hidden={!open} className="relative min-h-0 w-full flex-1">
      {desktop && (
        <>
          {/* Mirror the shell's Windows/GTK control insets and macOS overlay height. */}
          <div ref={caption} aria-hidden className="invisible absolute right-0 top-0 h-[var(--mp-header-height,36px)] w-[var(--mp-caption-space,0px)]" />
          <div ref={drag} data-tauri-drag-region className="absolute left-0 top-0 z-10" />
        </>
      )}
      <iframe
        ref={iframe}
        title={t('tileArt.title')}
        src={root + 'petitbeads/index.html' + (desktop ? '#desktop' : '')}
        sandbox={desktop ? 'allow-scripts' : 'allow-scripts allow-downloads allow-popups allow-popups-to-escape-sandbox'}
        className="block h-full w-full border-0"
      />
    </div>
  );
}
