import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { motionAllowed } from '@/utils/controlMotion';
import './dyeFlowerList.css';

// Keep the content visible while it slides closed, but remove it from the tab order immediately.
export function useDyeDisclosure(initiallyOpen = false) {
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  const [phase, setPhase] = useState<'closed' | 'open' | 'closing'>(initiallyOpen ? 'open' : 'closed');
  const expanded = phase === 'open';

  useLayoutEffect(() => {
    if (phase !== 'closing') return;
    // A hidden panel or a cancelled transition may never dispatch transitionend.
    const transition = panel.current?.getAnimations?.().find(animation =>
      'transitionProperty' in animation && animation.transitionProperty === 'grid-template-rows');
    if (!transition) {
      setPhase('closed');
      return;
    }
    let cancelled = false;
    const finish = () => {
      if (!cancelled) setPhase('closed');
    };
    void transition.finished.then(finish, finish);
    return () => { cancelled = true; };
  }, [phase]);

  function setExpanded(next: boolean) {
    if (next) setPhase('open');
    else if (expanded) setPhase(motionAllowed() ? 'closing' : 'closed');
  }

  function renderPanel(content: () => ReactNode) {
    return (
      <div ref={panel} id={id} className="mp-dye-extra" data-expanded={expanded} inert={!expanded}>
        <div className="min-h-0 overflow-hidden">
          {phase !== 'closed' && content()}
        </div>
      </div>
    );
  }

  return { id, expanded, setExpanded, renderPanel };
}
