import i18n from '@/i18n';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { FeedbackScreenshots } from '@/components/settings/FeedbackScreenshots';
import { describe, expect, it, vi } from 'vitest';
import { strFromU8, unzipSync, zipSync } from 'fflate';
import { feedbackArchive, maxShotBytes, readShot, reportImage, uidMasks, wrapReport } from '@/utils/feedbackImages';
import uidBoxes from '../../tests/fixtures/uid_boxes.json';

vi.mock('@/utils/useExportLogs', () => ({ exportDiagnosticLogs: vi.fn() }));
vi.mock('@/utils/paths', () => ({ isTauri: () => false }));

describe('feedback screenshots', () => {
  it('offers all report actions before any screenshot is added or copied', () => {
    const html = renderToStaticMarkup(createElement(FeedbackScreenshots, {
      report: 'report', logs: [], onCopyText: vi.fn(), onPacking: vi.fn(),
    }));
    for (const key of ['saveImage', 'copy', 'zip', 'copyImage'] as const) {
      expect(html).toContain(`${i18n.t(`feedback.${key}`)}</button>`);
    }
  });

  // Agent（tests/test_telemetry.py）和主机端（diagnostic_images.rs）读同一张表。
  it.each(uidBoxes)('covers the corner and the phone line of every part the game may fill at $size', ({ size, parts }) => {
    expect(uidMasks(size[0], size[1])).toEqual(parts.flatMap(({ corner, phone }) => [corner, phone])
      .map(([x, y, width, height]) => ({ x, y, width, height })));
  });

  // 手机打开时这一行离左边、离画面正中的距离，按 1280 × 720 算，量自 16:9、16:10 和 21:9 的录像。
  it.each([
    [1280, 720, 147], [1920, 1080, 147], [1280, 800, 159], [2560, 1600, 159], [2560, 1080, 147], [3440, 1440, 147],
  ])('hides the UID line of an open phone at %i x %i but not the name above it', (width, height, left) => {
    const scale = Math.min(width / 1280, height / 720);
    const covered = (x: number, y: number) => uidMasks(width, height).some((mask) => (
      x >= mask.x && x <= mask.x + mask.width && y >= mask.y && y <= mask.y + mask.height
    ));
    for (const x of [left, left + 106]) {
      expect(covered(x * scale, height / 2 - 209.5 * scale)).toBe(true);
      expect(covered(x * scale, height / 2 - 194.5 * scale)).toBe(true);
      expect(covered(x * scale, height / 2 - 214 * scale)).toBe(false);
    }
  });

  // 图的宽高，游戏占着的那一块 [左, 上, 宽, 高]，手机打开时那一行离它左边多远。其余是黑边。
  it.each([
    ['above and below', [1280, 800], [0, 40, 1280, 720], 147],
    ['above and below', [1920, 1200], [0, 60, 1920, 1080], 147],
    ['at the sides', [1720, 720], [220, 0, 1280, 720], 147],
    ['at the sides', [1920, 804], [245, 0, 1430, 804], 147],
    ['at the sides', [1920, 1080], [96, 0, 1728, 1080], 159],
    ['at the sides', [1920, 540], [315, 0, 1290, 540], 147],
    ['above, the title bar of a window', [1280, 748], [0, 28, 1280, 720], 147],
  ])('hides both UIDs when there are bars %s: %j with the game in %j', (_, [width, height], [left, top, w, h], line) => {
    const scale = Math.min(w / 1280, h / 720);
    const hidden = (x1: number, y1: number, x2: number, y2: number) => uidMasks(width, height).some((mask) => (
      mask.x <= x1 && mask.y <= y1 && mask.x + mask.width >= x2 && mask.y + mask.height >= y2
    ));
    const middle = top + h / 2, right = left + w, bottom = top + h;
    expect(hidden(left + line * scale, middle - 209.5 * scale, left + (line + 106) * scale, middle - 194.5 * scale)).toBe(true);
    expect(hidden(right - 133 * scale, bottom - 13 * scale, right - 36 * scale, bottom - 4 * scale)).toBe(true);
  });

  it('wraps mixed text without dropping newlines or splitting surrogate pairs', () => {
    expect(wrapReport('故障🧪A\n\n1234', (text) => Array.from(text).length <= 2))
      .toEqual(['故障', '🧪A', '', '12', '34']);
    expect(wrapReport('HDR auto', (text) => text.length <= 5)).toEqual(['HDR ', 'auto']);
  });

  it('checks the wrapped height before drawing an oversized report', () => {
    const ctx = { canvas: { height: 1 }, measureText: () => ({ width: 1 }), fillRect: vi.fn(), fillText: vi.fn() };
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => ctx }) });
    try {
      expect(reportImage(Array(384).fill('x').join('\n'), [])?.height).toBe(13976);
      expect(reportImage(Array(385).fill('x').join('\n'), [])).toBeNull();
      expect(ctx.fillRect).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('rejects disguised SVGs and oversized files before decoding', async () => {
    await expect(readShot(new Blob(['<svg/>'], { type: 'image/png' }))).rejects.toThrow('Unsupported');
    await expect(readShot(new Blob([new Uint8Array(maxShotBytes + 1)]))).rejects.toThrow('too large');
  });

  it('checks compressed image dimensions before creating a decoder', async () => {
    const png = new DataView(new ArrayBuffer(24));
    png.setUint32(0, 0x89504e47);
    png.setUint32(4, 0x0d0a1a0a);
    png.setUint32(8, 13);
    png.setUint32(12, 0x49484452);
    png.setUint32(16, 8000);
    png.setUint32(20, 8000);
    const jpeg = new Uint8Array(30);
    jpeg.set([0xff, 0xd8, 0xff, 0xe1, 0, 4, 0, 0, 0xff, 0xc2, 0, 17, 8, 32, 0, 32, 0]);
    const webp = new Uint8Array(30);
    webp.set(new TextEncoder().encode('RIFF0000WEBPVP8X'));
    webp.fill(255, 24);
    for (const header of [png, jpeg, webp]) {
      await expect(readShot(new Blob([header]))).rejects.toThrow('Invalid dimensions');
    }
  });

  it('includes the intact diagnostic ZIP only on request, even with no screenshots', async () => {
    const diagnostics = zipSync({ 'export-manifest.txt': new Uint8Array([1, 2, 3]) });
    const zip = await feedbackArchive('preview', ['extra context'], [], diagnostics);
    const files = unzipSync(new Uint8Array(await zip.arrayBuffer()));
    expect(files['diagnostics.zip']).toEqual(diagnostics);
    expect(strFromU8(files['logs.txt'])).toBe('extra context');
    expect(strFromU8(files['report.txt'])).toBe('preview');
  });

  it('keeps the exact preview and omits unselected logs', async () => {
    const archive = async (logs: string[]) => {
      const zip = await feedbackArchive('反馈\n任务一', logs, []);
      return unzipSync(new Uint8Array(await zip.arrayBuffer()));
    };
    const files = await archive([]);
    expect(Object.keys(files)).toEqual(['report.txt']);
    expect(strFromU8(files['report.txt'])).toBe('反馈\n任务一');
    expect(strFromU8((await archive(['错误', '警告']))['logs.txt'])).toBe('错误\n警告');
  });
});
