import { useLayoutEffect, useRef, useState, type RefObject } from 'react';

type Stage = 'dot' | 'summary' | 'card';
const rank = { dot: 0, summary: 1, card: 2 };

// Resize the native WebView once per transition. Grow before revealing the
// content and defer shrinking until the old content is completely clipped.
export function useIslandMotion(
  root: RefObject<HTMLDivElement | null>,
  target: Stage,
  position: string,
  dotSize: number,
  summaryWidth: number,
  disabled = false,
) {
  const [retained, setRetained] = useState(target);
  const previous = useRef(target);
  const running = useRef<Animation[]>([]);
  const stage = !disabled && rank[retained] > rank[target] ? retained : target;

  useLayoutEffect(() => () => {
    running.current.forEach(a => a.cancel());
    running.current = [];
  }, []);

  useLayoutEffect(() => {
    const el = root.current;
    const from = previous.current;
    previous.current = target;
    if (from === target && !disabled) return;
    const opening = rank[target] > rank[from];
    const small = opening ? from : target;
    const body = el?.querySelector<HTMLElement>('[data-island-body]');
    // Sample before cancelling so rapid reversals start at the painted frame.
    const header = el?.querySelector<HTMLElement>('[data-island-header]');
    const interrupted = running.current.length > 0;
    const rows = Array.from(header?.querySelectorAll<HTMLElement>('[data-island-row]') ?? []);
    const margins = rows.map(row => {
      const style = getComputedStyle(row);
      return { marginLeft: style.marginLeft, marginRight: style.marginRight };
    });
    const headerStyle = interrupted && header ? getComputedStyle(header) : null;
    const currentHeader = headerStyle && { transform: headerStyle.transform, opacity: headerStyle.opacity };
    const clip = interrupted && el ? getComputedStyle(el).clipPath : 'none';
    const opacity = interrupted && body ? getComputedStyle(body).opacity : null;
    const transform = interrupted && body ? getComputedStyle(body).transform : null;
    running.current.forEach(a => a.cancel());
    running.current = [];
    if (!el?.animate || disabled || !el.offsetHeight ||
        document.documentElement.dataset.mpMotion === 'off' ||
        window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      setRetained(target);
      return;
    }

    const dot = small === 'dot';
    const dx = Math.max(0, el.offsetWidth - (dot ? dotSize : summaryWidth));
    const dy = Math.max(0, el.offsetHeight - (dot ? dotSize : (body?.offsetTop ?? el.offsetHeight) + 2));
    const left = position.endsWith('right') ? dx : position.endsWith('left') ? 0 : dx / 2;
    const top = position.startsWith('bottom') ? dy : 0;
    const radius = getComputedStyle(el).borderTopLeftRadius;
    const closed = `inset(${top}px ${dx-left}px ${dy-top}px ${left}px round ${dot ? dotSize / 2 + 'px' : radius})`;
    const full = `inset(0px round ${radius})`;
    const duration = opening ? 370 : 235;
    const timing = {
      duration,
      easing: opening ? 'cubic-bezier(.18,.84,.24,1)' : 'cubic-bezier(.42,0,.32,1)',
      fill: 'both' as const,
    };
    const shell = el.animate([
      { clipPath: clip !== 'none' ? clip : opening ? closed : full },
      { clipPath: opening ? full : closed },
    ], timing);
    running.current.push(shell);
    // Follow the clipped edge without resizing either observed element.
    if (!dot && dx) {
      const narrow = { marginLeft: left + 'px', marginRight: (dx - left) + 'px' };
      const wide = { marginLeft: '0px', marginRight: '0px' };
      rows.forEach((row, i) => running.current.push(row.animate([
        interrupted ? margins[i] : opening ? narrow : wide, opening ? wide : narrow,
      ], timing)));
    }
    if (header && (dot || top || currentHeader)) {
      const smallHeader = { transform: dot ? 'scale(.94)' : 'translateY(' + top + 'px)', opacity: dot ? 0 : 1 };
      const largeHeader = { transform: 'none', opacity: 1 };
      running.current.push(header.animate([
        currentHeader ?? (opening ? smallHeader : largeHeader), opening ? largeHeader : smallHeader,
      ], timing));
    }
    if (opening) setRetained(target);
    if (body) {
      const tucked = 'translateY(-12px) scale(.965)';
      running.current.push(body.animate([
        { opacity: opacity ?? (opening ? 0 : 1), transform: transform ?? (opening ? tucked : 'none') },
        ...(opening ? [{ opacity: 1, transform: 'translateY(2px) scale(1.006)', offset: .72 }] : []),
        { opacity: opening ? 1 : 0, transform: opening ? 'none' : tucked },
      ], { duration: opening ? duration : 165, easing: 'cubic-bezier(.25,.7,.35,1)', fill: 'both' }));
    }
    shell.onfinish = () => {
      if (running.current[0] !== shell) return;
      setRetained(target);
      // Keep the final clip until React commits the smaller layout.
      if (opening) {
        running.current.forEach(a => a.cancel());
        running.current = [];
      }
    };
  }, [target, root, position, dotSize, summaryWidth, disabled]);

  useLayoutEffect(() => {
    if (stage === target && running.current[0]?.playState === 'finished') {
      running.current.forEach(a => a.cancel());
      running.current = [];
    }
  }, [stage, target]);
  return stage;
}
