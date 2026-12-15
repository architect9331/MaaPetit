import { useEffect, useRef, type RefObject } from 'react';
import clsx from 'clsx';
import { useAppStore } from '@/stores/appStore';
import {
  playSelectionIndicator,
  playSelectionTraversal,
  getSelectionTraversalPath,
  type SelectionIndicatorPose,
} from '@/utils/interfaceMotion';

interface SelectionIndicatorProps {
  containerRef: RefObject<HTMLElement | null>;
  activeKey: string;
  variant: 'nav' | 'segmented';
  /** 兄弟项布局变化可能移动当前项但不会改变其尺寸，用它触发重新测量。 */
  layoutKey?: string;
  /** 按实际渲染顺序经过中间项，而不是远距离时直接跳过去。 */
  traverseOrdered?: boolean;
}

export function SelectionIndicator({
  containerRef,
  activeKey,
  variant,
  layoutKey,
  traverseOrdered = false,
}: SelectionIndicatorProps) {
  const indicatorRef = useRef<HTMLDivElement>(null);
  const previousPoseRef = useRef<SelectionIndicatorPose | null>(null);
  const previousKeyRef = useRef(activeKey);
  const motionInterruptedRef = useRef(false);
  const interfaceMotionEnabled = useAppStore((state) => state.interfaceMotionEnabled);

  useEffect(() => {
    const container = containerRef.current;
    const indicator = indicatorRef.current;
    if (
      !container ||
      !indicator ||
      typeof container.querySelectorAll !== 'function' ||
      typeof container.getBoundingClientRect !== 'function'
    ) return;

    let currentAnimation: Animation | null = null;
    let disposed = false;
    const motionInterrupted = motionInterruptedRef.current;
    motionInterruptedRef.current = false;

    const findElement = (key: string) =>
      Array.from(container.querySelectorAll<HTMLElement>('[data-selection-key]')).find(
        (element) => element.getAttribute('data-selection-key') === key,
      );
    const findActive = () => findElement(activeKey);

    const isClippedByScrollPort = (element: Element) => {
      const rect = element.getBoundingClientRect();
      const centerY = rect.top + rect.height / 2;
      let parent = element.parentElement;
      while (parent) {
        const style = getComputedStyle(parent);
        if (
          (style.overflowY === 'auto' || style.overflowY === 'scroll') &&
          parent.scrollHeight > parent.clientHeight + 1
        ) {
          const viewport = parent.getBoundingClientRect();
          if (centerY < viewport.top || centerY > viewport.bottom) return true;
        }
        if (parent === container) break;
        parent = parent.parentElement;
      }
      return false;
    };

    const findScrollContainers = (root: Element): HTMLElement[] => {
      const result: HTMLElement[] = [];
      const walk = (el: Element) => {
        if (
          typeof (el as HTMLElement).getBoundingClientRect !== 'function'
        ) return;
        const htmlEl = el as HTMLElement;
        const style = getComputedStyle(htmlEl);
        const isScroll =
          (style.overflowY === 'auto' || style.overflowY === 'scroll') &&
          htmlEl.scrollHeight > htmlEl.clientHeight + 1;
        if (isScroll) result.push(htmlEl);
        for (const child of Array.from(el.children)) walk(child);
      };
      walk(root);
      return result;
    };

    const update = () => {
      if (disposed) return;
      const active = findActive();
      if (!active) {
        indicator.style.opacity = '0';
        previousPoseRef.current = null;
        previousKeyRef.current = activeKey;
        return;
      }

      const containerRect = container.getBoundingClientRect();
      const measure = (element: Element): SelectionIndicatorPose => {
        const rect = element.getBoundingClientRect();
        return {
          x: rect.left - containerRect.left + container.scrollLeft,
          y: rect.top - containerRect.top + container.scrollTop,
          width: rect.width,
          height: rect.height,
        };
      };
      const next = measure(active);
      if (next.width <= 0 || next.height <= 0) {
        indicator.style.opacity = '0';
        previousPoseRef.current = null;
        previousKeyRef.current = activeKey;
        return;
      }

      const previous = previousPoseRef.current;
      const previousKey = previousKeyRef.current;
      const selectionChanged = previousKey !== activeKey;
      const animationInFlight =
        currentAnimation !== null && currentAnimation.playState === 'running';
      if (animationInFlight) {
        currentAnimation?.cancel();
        currentAnimation = null;
      }
      previousPoseRef.current = next;
      previousKeyRef.current = activeKey;

      indicator.style.width = `${next.width}px`;
      indicator.style.height = `${next.height}px`;
      indicator.style.transform = `translate3d(${next.x}px, ${next.y}px, 0)`;
      indicator.style.opacity = '1';

      if (selectionChanged && previous && !animationInFlight && !motionInterrupted) {
        if (traverseOrdered) {
          const visibleStops = Array.from(
            container.querySelectorAll<HTMLElement>('[data-selection-key]'),
          ).flatMap((element) => {
            if (isClippedByScrollPort(element)) return [];
            const pose = measure(element);
            if (pose.width <= 0 || pose.height <= 0) return [];
            const key = element.getAttribute('data-selection-key');
            return key ? [{ key, pose }] : [];
          });
          const path = getSelectionTraversalPath(visibleStops, previousKey, activeKey);
          if (path.length > 2) {
            currentAnimation = playSelectionTraversal(
              indicator,
              path.map((stop) => stop.pose),
              interfaceMotionEnabled,
            );
          } else if (path.length === 2) {
            currentAnimation = playSelectionIndicator(
              indicator,
              path[0].pose,
              path[1].pose,
              interfaceMotionEnabled,
            );
          }
        } else {
          currentAnimation = playSelectionIndicator(
            indicator,
            previous,
            next,
            interfaceMotionEnabled,
          );
        }
      }
    };

    update();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    observer?.observe(container);
    const active = findActive();
    if (active) observer?.observe(active);

    const scrollContainers = findScrollContainers(container);
    scrollContainers.forEach((sc) => sc.addEventListener('scroll', update, { passive: true }));

    return () => {
      disposed = true;
      observer?.disconnect();
      if (
        currentAnimation !== null &&
        currentAnimation.playState === 'running'
      ) {
        motionInterruptedRef.current = true;
      }
      currentAnimation?.cancel();
      scrollContainers.forEach((sc) => sc.removeEventListener('scroll', update));
    };
  }, [activeKey, containerRef, interfaceMotionEnabled, layoutKey, traverseOrdered]);

  return (
    <div
      ref={indicatorRef}
      aria-hidden="true"
      data-selection-indicator={variant}
      data-active-selection={activeKey}
      className={clsx('mp-selection-indicator', `mp-selection-indicator-${variant}`)}
      style={{ opacity: 0 }}
    />
  );
}
