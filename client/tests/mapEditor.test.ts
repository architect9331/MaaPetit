import { describe, expect, it } from 'vitest';
import { footprint, hit, home, viewport, zoomAt, type Design } from '../src/windows/mapEditor/grid';
import { worldToScreen } from '../src/windows/minimapCanvas';

describe('map editor on minimap canvas', () => {
  for (const [width, height, cssW, cssH] of [
    [208, 192, 1280, 720],
    [208, 144, 1280, 800],
  ]) {
    it('round trips every cell in ' + height + ' rows', () => {
      const doc = { width, height } as Design;
      const vp = viewport(cssW, cssH, doc, zoomAt(home, 40, 60, 3));
      let errors = 0;
      for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) {
          const [sx, sy] = worldToScreen(x + 0.5, y + 0.5, vp);
          if (hit(vp, sx, sy) !== y * width + x) errors++;
        }
      expect(errors).toBe(0);
      expect(hit(vp, vp.offsetX - 0.1, vp.offsetY)).toBe(-1);
    });
  }
  it('clips 2x2 strokes to the region, fills skipped cells once', () => {
    const cells = new Set<number>();
    footprint(cells, 11, 16, 2, { width: 10, region: [1, 1, 5, 2] } as Design);
    expect([...cells].sort()).toEqual([11, 12, 13, 14, 15, 21, 22, 23, 24, 25]);
  });
});
