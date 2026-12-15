import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  composeSelectionTraversalPoses,
  getNearestSelectionStop,
  getSelectionTraversalOffsets,
  getSelectionTraversalPath,
  type SelectionIndicatorPose,
} from '@/utils/interfaceMotion';

const indicator = readFileSync(
  new URL('../src/components/ui/SelectionIndicator.tsx', import.meta.url),
  'utf8',
);
const motion = readFileSync(new URL('../src/utils/interfaceMotion.ts', import.meta.url), 'utf8');

const keys = (stops: Array<{ key: string }>) => stops.map((stop) => stop.key);

describe('ordered navigation selection motion', () => {
  const stops = [
    { key: 'main' },
    { key: 'crop' },
    { key: 'flower' },
    { key: 'cooking' },
    { key: 'statistics' },
  ];

  it('visits every rendered entry between the old and new selection', () => {
    expect(keys(getSelectionTraversalPath(stops, 'main', 'statistics'))).toEqual([
      'main',
      'crop',
      'flower',
      'cooking',
      'statistics',
    ]);
    expect(keys(getSelectionTraversalPath(stops, 'statistics', 'main'))).toEqual([
      'statistics',
      'cooking',
      'flower',
      'crop',
      'main',
    ]);
  });

  it('keeps adjacent movement to the two endpoints and does nothing for the same entry', () => {
    expect(keys(getSelectionTraversalPath(stops, 'main', 'crop'))).toEqual(['main', 'crop']);
    expect(keys(getSelectionTraversalPath(stops, 'flower', 'flower'))).toEqual([]);
  });

  it('uses only the entries the caller makes available', () => {
    const visibleStops = [
      { key: 'main' },
      { key: 'flower' },
      { key: 'statistics' },
    ];
    expect(keys(getSelectionTraversalPath(visibleStops, 'main', 'statistics'))).toEqual([
      'main',
      'flower',
      'statistics',
    ]);
    expect(getSelectionTraversalPath(visibleStops, 'main', 'crop')).toEqual([]);
  });

  it('wires ordered traversal only into the navigation indicator', () => {
    expect(indicator).toContain('getSelectionTraversalPath(stops, anchor.key, targetKey)');
    expect(indicator).toContain('playSelectionTraversal(');
    expect(indicator).toContain('composeSelectionTraversalPoses(');
    expect(indicator).toContain('getCurrentPose(containerRect)');
    expect(indicator).toContain('traverseOrdered = false');
    expect(indicator).toContain(
      "container.addEventListener('scroll', scheduleUpdate, { capture: true, passive: true })",
    );
    expect(indicator).not.toContain('isClippedByScrollPort');
    expect(indicator).not.toContain('motionInterruptedRef');
    expect(motion).toContain('MAX_SELECTION_TRAVERSAL_DURATION');
    expect(motion).toContain('SELECTION_TRAVERSAL_HOP_DURATION');
  });

  it('continues a rapid selection change from the highlight currently on screen', () => {
    const pose = (y: number): SelectionIndicatorPose => ({
      x: 0,
      y,
      width: 180,
      height: 32,
    });
    const orderedStops = [
      { key: 'main', pose: pose(0) },
      { key: 'crop', pose: pose(40) },
      { key: 'flower', pose: pose(80) },
      { key: 'statistics', pose: pose(160) },
    ];
    const midFlight = pose(70);

    expect(getNearestSelectionStop(orderedStops, midFlight)?.key).toBe('flower');

    const remainingPath = getSelectionTraversalPath(orderedStops, 'flower', 'statistics');
    const poses = composeSelectionTraversalPoses(
      midFlight,
      remainingPath.map((stop) => stop.pose),
    );
    expect(poses[0]).toEqual(midFlight);
    expect(poses[poses.length - 1]).toEqual(pose(160));
    expect(poses).toHaveLength(3);
  });

  it('collapses a start pose that already matches the first path stop', () => {
    const pose = (y: number): SelectionIndicatorPose => ({
      x: 0,
      y,
      width: 180,
      height: 32,
    });
    const path = [pose(0), pose(40), pose(80)];
    expect(composeSelectionTraversalPoses(pose(0), path)).toHaveLength(3);
    expect(composeSelectionTraversalPoses(null, path)).toEqual(path);
  });

  it('gives uneven row gaps a single continuous, distance-based speed profile', () => {
    const pose = (y: number): SelectionIndicatorPose => ({
      x: 0,
      y,
      width: 180,
      height: 32,
    });
    const offsets = getSelectionTraversalOffsets([pose(0), pose(20), pose(100)]);
    expect(offsets[0]).toBe(0);
    expect(offsets[1]).toBeCloseTo(0.2);
    expect(offsets[2]).toBeCloseTo(1);
  });

  it('uses one easing curve for the whole sweep instead of easing each row', () => {
    const start = motion.indexOf('export function playSelectionTraversal');
    const traversal = motion.slice(start, motion.indexOf('export function', start + 1));
    expect(traversal).toContain('easing: SELECTION_TRAVERSAL_EASING');
    expect(traversal.match(/easing\s*:/g)).toHaveLength(1);
    expect(traversal).not.toContain('cubic-bezier(0.4, 0, 0.2, 1)');
  });

  it('respects the app motion switch and the system reduced-motion preference', () => {
    expect(motion).toMatch(
      /export function playSelectionTraversal\([\s\S]*window\.matchMedia\('\(prefers-reduced-motion: reduce\)'\)\.matches/s,
    );
  });
});
