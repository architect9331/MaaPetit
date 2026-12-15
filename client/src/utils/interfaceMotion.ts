const activeEntries = new WeakMap<HTMLElement, Animation>();

export function playInterfaceEntry(
  element: HTMLElement | null,
  enabled: boolean,
): Animation | null {
  if (!element) return null;

  activeEntries.get(element)?.cancel();
  activeEntries.delete(element);

  if (
    !enabled ||
    typeof window === 'undefined' ||
    window.matchMedia('(prefers-reduced-motion: reduce)').matches ||
    typeof element.animate !== 'function'
  ) {
    return null;
  }

  const animation = element.animate([
    { opacity: 0.96, transform: 'translate3d(0, 4px, 0)' },
    { opacity: 1, transform: 'translate3d(0, 0, 0)' },
  ], {
    duration: 200,
    easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
  });
  activeEntries.set(element, animation);
  return animation;
}

export interface SelectionIndicatorPose {
  x: number;
  y: number;
  width: number;
  height: number;
}

const activeSelections = new WeakMap<HTMLElement, Animation>();
/** 远距离移动会形成突兀的横扫效果，因此直接落到新选项。 */
export const MAX_SELECTION_INDICATOR_DISTANCE = 200;
const SELECTION_TRAVERSAL_BASE_DURATION = 200;
const SELECTION_TRAVERSAL_HOP_DURATION = 80;
const MAX_SELECTION_TRAVERSAL_DURATION = 800;
const roundMotionValue = (value: number) => Math.round(value * 1_000_000) / 1_000_000;
const selectionTranslate = ({ x, y }: SelectionIndicatorPose) =>
  `translate3d(${roundMotionValue(x)}px, ${roundMotionValue(y)}px, 0)`;
const selectionDistance = (previous: SelectionIndicatorPose, next: SelectionIndicatorPose) =>
  Math.hypot(
    next.x + next.width / 2 - (previous.x + previous.width / 2),
    next.y + next.height / 2 - (previous.y + previous.height / 2),
  );

/**
 * Returns every rendered stop between the previous and next selection in visual order.
 * The caller supplies the rendered stops, so no second navigation order has to be maintained.
 */
export function getSelectionTraversalPath<T extends { key: string }>(
  stops: readonly T[],
  previousKey: string,
  nextKey: string,
): T[] {
  const previousIndex = stops.findIndex((stop) => stop.key === previousKey);
  const nextIndex = stops.findIndex((stop) => stop.key === nextKey);
  if (previousIndex < 0 || nextIndex < 0 || previousIndex === nextIndex) return [];

  const step = nextIndex > previousIndex ? 1 : -1;
  const path: T[] = [];
  for (let index = previousIndex; ; index += step) {
    path.push(stops[index]);
    if (index === nextIndex) break;
  }
  return path;
}

/** Finds where an in-flight highlight currently belongs in the rendered order. */
export function getNearestSelectionStop<T extends { key: string; pose: SelectionIndicatorPose }>(
  stops: readonly T[],
  pose: SelectionIndicatorPose,
): T | null {
  let nearest: T | null = null;
  let nearestDistance = Number.POSITIVE_INFINITY;
  for (const stop of stops) {
    const distance = selectionDistance(pose, stop.pose);
    if (distance < nearestDistance) {
      nearest = stop;
      nearestDistance = distance;
    }
  }
  return nearest;
}

const isSameSelectionPose = (left: SelectionIndicatorPose, right: SelectionIndicatorPose) =>
  Math.abs(left.x - right.x) < 0.5 &&
  Math.abs(left.y - right.y) < 0.5 &&
  Math.abs(left.width - right.width) < 0.5 &&
  Math.abs(left.height - right.height) < 0.5;

/**
 * Starts from the highlight's real current box, then walks the remaining stops. Consecutive
 * duplicates are collapsed so a click that interrupts an animation continues smoothly.
 */
export function composeSelectionTraversalPoses(
  current: SelectionIndicatorPose | null,
  stops: readonly SelectionIndicatorPose[],
): SelectionIndicatorPose[] {
  const poses: SelectionIndicatorPose[] = [];
  const append = (pose: SelectionIndicatorPose) => {
    const last = poses[poses.length - 1];
    if (!last || !isSameSelectionPose(last, pose)) poses.push(pose);
  };
  if (current) append(current);
  stops.forEach(append);
  return poses;
}

const getSelectionTraversalDuration = (stopCount: number) =>
  Math.min(
    MAX_SELECTION_TRAVERSAL_DURATION,
    SELECTION_TRAVERSAL_BASE_DURATION +
      Math.max(0, stopCount - 2) * SELECTION_TRAVERSAL_HOP_DURATION,
  );

/**
 * Moves the highlight through each rendered row instead of crossing a long distance in one
 * sweep. Intermediate stops make the travel follow the navigation order.
 */
export function playSelectionTraversal(
  element: HTMLElement | null,
  stops: readonly SelectionIndicatorPose[],
  enabled: boolean,
): Animation | null {
  if (!element) return null;

  activeSelections.get(element)?.cancel();
  activeSelections.delete(element);

  if (
    stops.length < 2 ||
    !enabled ||
    typeof window === 'undefined' ||
    window.matchMedia('(prefers-reduced-motion: reduce)').matches ||
    typeof element.animate !== 'function'
  ) {
    return null;
  }

  const target = stops[stops.length - 1];
  const keyframes: Keyframe[] = stops.map((stop, index) => ({
    transform: `${selectionTranslate(stop)} scale(${roundMotionValue(stop.width / target.width)}, ${roundMotionValue(stop.height / target.height)})`,
    offset: index / (stops.length - 1),
    easing:
      index === stops.length - 1 ? 'linear' : 'cubic-bezier(0.4, 0, 0.2, 1)',
  }));
  const animation = element.animate(keyframes, {
    duration: getSelectionTraversalDuration(stops.length),
  });
  activeSelections.set(element, animation);
  return animation;
}

export function getSelectionIndicatorTransforms(
  previous: SelectionIndicatorPose,
  next: SelectionIndicatorPose,
) {
  const scaleX = roundMotionValue(previous.width / next.width);
  const scaleY = roundMotionValue(previous.height / next.height);
  return {
    from: `${selectionTranslate(previous)} scale(${scaleX}, ${scaleY})`,
    to: `${selectionTranslate(next)} scale(1, 1)`,
  };
}

export function playSelectionIndicator(
  element: HTMLElement | null,
  previous: SelectionIndicatorPose,
  next: SelectionIndicatorPose,
  enabled: boolean,
): Animation | null {
  if (!element) return null;

  activeSelections.get(element)?.cancel();
  activeSelections.delete(element);

  if (selectionDistance(previous, next) > MAX_SELECTION_INDICATOR_DISTANCE) {
    return null;
  }

  if (
    !enabled ||
    typeof window === 'undefined' ||
    window.matchMedia('(prefers-reduced-motion: reduce)').matches ||
    typeof element.animate !== 'function'
  ) {
    return null;
  }

  const transforms = getSelectionIndicatorTransforms(previous, next);
  const animation = element.animate([
    { transform: transforms.from },
    { transform: transforms.to },
  ], {
    duration: 220,
    easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
  });
  activeSelections.set(element, animation);
  return animation;
}
