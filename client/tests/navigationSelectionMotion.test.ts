import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { getSelectionTraversalPath } from '@/utils/interfaceMotion';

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
    expect(indicator).toContain('getSelectionTraversalPath(visibleStops, previousKey, activeKey)');
    expect(indicator).toContain('playSelectionTraversal(');
    expect(indicator).toContain('isClippedByScrollPort(element)');
    expect(indicator).toContain('traverseOrdered = false');
    expect(motion).toContain('MAX_SELECTION_TRAVERSAL_DURATION');
    expect(motion).toContain('SELECTION_TRAVERSAL_HOP_DURATION');
  });

  it('respects the app motion switch and the system reduced-motion preference', () => {
    expect(motion).toMatch(
      /export function playSelectionTraversal\([\s\S]*window\.matchMedia\('\(prefers-reduced-motion: reduce\)'\)\.matches/s,
    );
  });
});
