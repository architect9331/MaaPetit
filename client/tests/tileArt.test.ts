import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pickDrawing, readDrop, saveDrawing } from '@/utils/tileArtDesktop';
import { Beads } from '@/features/tile-art/engine';
import { importDesign, TextureError, exportName } from '@/features/tile-art/files';
import { Drawing } from '@/features/tile-art/render';
import { tiles } from '@/features/tile-art/tiles';
import { PAGES } from '@/components/shell/pages';
import { GAME_ICONS } from '@/assets/gameIcons';
import { defaults, selectedLayer, toggleMaterial } from '@/features/tile-art/design';

describe('native tile art workbench', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('starts with the local 55 by 55 mixed example and all tile types', () => {
    expect(defaults).toMatchObject({ w: 55, h: 55, mode: 'both', base: 26 });
    expect(defaults.ids).toEqual(tiles.map((_, i) => i));
    expect(tiles).toHaveLength(29);
    expect(readFileSync(new URL('../public/favicon.png', import.meta.url)).length).toBeGreaterThan(0);
  });

  it('combines materials without replacing a selection and restores the remaining layer', () => {
    const first = toggleMaterial(new Set(), 26);
    const mixed = toggleMaterial(first, 'line');
    expect([...first]).toEqual([26]);
    expect(selectedLayer(mixed, 'tile')).toBe('all');
    expect(selectedLayer(toggleMaterial(mixed, 26), 'all')).toBe('stamp');
    expect(selectedLayer(toggleMaterial(mixed, 'line'), 'all')).toBe('tile');
    expect(selectedLayer(new Set(), 'all')).toBe('tile');
  });

  it('reads the 68aa0332 fixture without changing tile IDs, oriented stamps or CSV vocabulary', () => {
    const csv = readFileSync(new URL('./fixtures/tile-art-legacy.csv', import.meta.url), 'utf8')
      .trimEnd().replace(/\r?\n/g, '\r\n');
    const model = Beads.readCSV(csv, tiles, Beads.code);
    expect(model).toMatchObject({ w: 8, h: 4, roads: 30, prints: 16 });
    expect(model.cells.map(c => c.tile)).toEqual([-1, ...Array.from({ length: 15 }, (_, i) => i), -1,
      ...Array.from({ length: 14 }, (_, i) => i + 15), 0]);
    expect(model.cells.slice(16).map(c => c.stamp)).toEqual([0, ...Array.from({ length: 15 }, (_, i) => i)]);
    expect(model.counts.get('line')).toBe(3);
    expect(model.counts.get('arc')).toBe(4);
    expect(Beads.writeCSV(model, tiles)).toBe(csv);
  });

  it('shares pending textures, retries failures and does not invalidate textures on bad input', async () => {
    const load = vi.spyOn(Drawing, 'load').mockRejectedValueOnce(new Error('texture')).mockResolvedValue(undefined);
    const decode = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('Image', class { decode = decode; });
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => ({ fillRect() {} }) }) });
    try {
      const failures = await Promise.allSettled([importDesign(), importDesign()]);
      expect(failures.every(r => r.status === 'rejected' && r.reason instanceof TextureError)).toBe(true);
      expect(load).toHaveBeenCalledTimes(1);
      const csv = new File([Beads.csvHeader + '\n1,1,,草地,,'], 'valid.csv');
      await expect(importDesign(csv)).resolves.toMatchObject({ model: { w: 1, h: 1 } });
      decode.mockRejectedValueOnce(new Error('invalid image'));
      await expect(importDesign()).rejects.toThrow('invalid image');
      await expect(importDesign()).resolves.toMatchObject({ source: { kind: 'example' } });
      expect(load).toHaveBeenCalledTimes(2);
    } finally { load.mockRestore(); }
  });

  it('round trips every placement mode with transparency and a restricted palette', () => {
    for (const mode of ['tile', 'stamp', 'both'] as const) {
      const pixels = Uint8ClampedArray.from({ length: 6 * 9 * 4 }, (_, i) => i % 4 === 3 ? 255 : (i * 79) % 256);
      const model = Beads.build(pixels, Beads.fit(3, 2, 3, 4), { mode, ids: [6, 9], w: 3, h: 4, base: -1 });
      expect(model.cells[0]).toMatchObject({ tile: -1, stamp: -1 });
      expect(model.cells.every(c => [-1, 6, 9].includes(c.tile))).toBe(true);
      const csv = Beads.writeCSV(model, tiles);
      const loaded = Beads.readCSV(csv, tiles, Beads.code);
      expect(loaded.counts).toEqual(model.counts);
      expect(Beads.writeCSV(loaded, tiles)).toBe(csv);
    }
  });

  it('rejects incomplete grids, duplicates, altered labels, HTML and invalid directions', () => {
    const row = '1,1,AA,城市柏油路,绿茵交叉印花,上右下左';
    for (const bad of [row + '\n' + row, row.replace('1,1', '2,2'), row.replace('AA', 'C'),
      row.replace('城市柏油路', '<img>'), row.slice(0, -1), row.replace('1,1', '161,1')]) {
      expect(() => Beads.readCSV(Beads.csvHeader + '\n' + bad, tiles, Beads.code)).toThrow();
    }
  });

  it('rounds the other dimension from original pixels and leaves overflow detectable', () => {
    const { proportionalSize } = Beads;
    expect(proportionalSize(55, 1920, 1080)).toBe(31);
    expect(proportionalSize(55, 1080, 1920)).toBe(98);
    expect(proportionalSize(1, 200, 1)).toBe(1);
    expect(proportionalSize(90, 9, 16)).toBe(160);
    expect(proportionalSize(100, 9, 16)).toBe(178);
  });

  it('keeps cells selectable in the fixed perspective preview', () => {
    const { project } = Drawing;
    const screen = project({ w: 81, h: 52 }, 850, 500, true, 2.3, { x: 44, y: -85 });
    for (const [x, y] of [[0, 0], [81, 0], [0, 52], [81, 52], [39.5, 27.5]]) {
      const [col, row] = screen.inverse(...screen.point(x, y));
      expect(col).toBeCloseTo(x);
      expect(row).toBeCloseTo(y);
    }
  });

  it('highlights the union of selected tiles and stamps across orientations and layers', () => {
    const context = {
      createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      putImageData: vi.fn(),
    };
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => context }) });
    const model = { w: 5, h: 1, cells: [
      { tile: 0, stamp: -1 }, { tile: 1, stamp: -1 }, { tile: 2, stamp: 0 },
      { tile: 0, stamp: 1 }, { tile: 2, stamp: -1 },
    ] };
    const selected = new Set<number | 'line'>();
    const dimmed = (layer: 'all' | 'tile' | 'stamp' = 'all', prints = true) => {
      const mask = Drawing.selectionMask(model, selected, layer, prints);
      if (!mask) return [];
      expect([mask.width, mask.height]).toEqual([5, 1]);
      const pixels = context.putImageData.mock.lastCall![0].data;
      return model.cells.flatMap((_, i) => pixels[4 * i + 3] ? [i] : []);
    };
    expect(dimmed()).toEqual([]);
    selected.add(0).add(1);
    expect(dimmed()).toEqual([2, 4]);
    selected.add('line');
    expect(dimmed()).toEqual([4]);
    expect(dimmed('tile')).toEqual([2, 4]);
    expect(dimmed('all', false)).toEqual([2, 4]);
    expect(dimmed('stamp')).toEqual([0, 1, 4]);
    selected.delete(0);
    expect(dimmed()).toEqual([0, 4]);
    selected.clear();
    expect(dimmed()).toEqual([]);
  });

  it('prepares each ground texture once within its original dimensions', async () => {
    const crops: number[][] = [];
    const context = {
      drawImage: (im: Image, x: number, y: number, width: number, height: number) => {
        crops.push([im.naturalWidth, im.naturalHeight, x, y, width, height]);
      },
      getImageData: () => ({ data: new Uint8ClampedArray(4).fill(255) }),
      putImageData: () => {},
    };
    let id = 0;
    class Image {
      naturalWidth = [2, 28].includes(id++) ? 32 : 40;
      naturalHeight = this.naturalWidth;
      async decode() {}
    }
    const document = { createElement: () => ({ getContext: () => context }) };
    vi.stubGlobal('document', document);
    vi.stubGlobal('Image', Image);
    await Drawing.load();
    expect(crops).toHaveLength(29);
    for (const [w, h, x, y, width, height] of crops) {
      expect(width + 2 * x).toBe(w);
      expect(height + 2 * y).toBe(h);
    }
  });

  it('uses the square red brick texture for the sidebar entry between album and statistics', () => {
    const pages = Object.keys(PAGES);
    expect(pages.filter((page) => ['album', 'tileArt', 'statistics'].includes(page))).toEqual(['album', 'tileArt', 'statistics']);
    expect(PAGES.tileArt.icon).toBe(GAME_ICONS.tileArt);
    const icon = readFileSync(new URL('../src/assets/icons/nav-tile-art.webp', import.meta.url));
    const texture = tiles.find(tile => tile.name === '波纹红砖路')?.tex;
    expect(texture).toBe('data:image/webp;base64,' + icon.toString('base64'));
  });

  it('exports the original coordinates, materials and stamp direction', () => {
    const bounds = Beads.fit(2, 1, 2, 1);
    const pixels = new Uint8ClampedArray(72);
    for (let y = 0; y < 3; y++) {
      for (let x = 0; x < 3; x++) pixels.set([255, 255, 255, 255], (y * 6 + x) * 4);
    }
    const plan = Beads.build(pixels, bounds, { w: 2, h: 1, mode: 'stamp', base: 26, ids: [] });
    const csv = Beads.writeCSV(plan, tiles);
    expect(csv).toBe(
      '\ufeff行,列,地砖编号,地砖名称,印花,朝向（上右下左）\r\n1,1,AA,城市柏油路,绿茵交叉印花,上右下左\r\n1,2,,草地,,',
    );
  });
});

const api = vi.hoisted(() => ({
  open: vi.fn(), stat: vi.fn(), readFile: vi.fn(), save: vi.fn(), writeFile: vi.fn(),
}));
vi.mock('@tauri-apps/plugin-fs', () => api);
vi.mock('@tauri-apps/plugin-dialog', () => api);

describe('tile art desktop bridge', () => {
  beforeEach(() => { vi.resetAllMocks(); });

  it.each([['C:\\art\\a.CSV', 'text/csv'], ['/tmp/pic.PNG', 'image/png']])(
    'reads %s without exposing the path', async (path, type) => {
      api.stat.mockResolvedValue({ isFile: true, size: 3 });
      api.readFile.mockResolvedValue(new Uint8Array([1, 2, 3]));
      const file = await readDrop(path);
      expect(file.name).toBe(path.split(/[\\/]/).pop());
      expect(file.type).toBe(type);
      expect(file.size).toBe(3);
    },
  );

  it.each([
    ['image', 'sample.PNG', 'image/png'],
    ['csv', '施工清单.CSV', 'text/csv'],
  ] as const)('imports %s through the native picker without sharing the full path', async (kind, name, type) => {
    api.open.mockResolvedValue('D:/art/' + name);
    api.stat.mockResolvedValue({ isFile: true, size: 3 });
    api.readFile.mockResolvedValue(new Uint8Array([1, 2, 3]));
    const file = await pickDrawing(kind);
    expect(api.open).toHaveBeenCalledWith({
      multiple: false, directory: false,
      filters: [{ name: expect.any(String), extensions: kind === 'csv'
        ? ['csv'] : ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif'] }],
    });
    expect(file?.name).toBe(name);
    expect(file?.type).toBe(type);
    expect(api.readFile).toHaveBeenCalledWith('D:/art/' + name);
  });

  it('leaves the current design intact after cancelling or picking the wrong kind', async () => {
    api.open.mockResolvedValueOnce(null).mockResolvedValueOnce('D:/art/a.png').mockResolvedValueOnce('D:/art/a.csv');
    await expect(pickDrawing('image')).resolves.toBeNull();
    await expect(pickDrawing('csv')).rejects.toThrow('unsupported');
    await expect(pickDrawing('image')).rejects.toThrow('unsupported');
    expect(api.stat).not.toHaveBeenCalled();
    expect(api.readFile).not.toHaveBeenCalled();
  });

  it('checks size before native imports and rejects files that changed during reading', async () => {
    api.open.mockResolvedValueOnce('a.csv').mockResolvedValueOnce('b.jpg').mockResolvedValueOnce('c.png');
    api.stat.mockResolvedValueOnce({ isFile: true, size: 4 * 1024 * 1024 + 1 })
      .mockResolvedValueOnce({ isFile: true, size: 16 * 1024 * 1024 + 1 })
      .mockResolvedValueOnce({ isFile: true, size: 12 });
    await expect(pickDrawing('csv')).rejects.toThrow('size');
    await expect(pickDrawing('image')).rejects.toThrow('size');
    expect(api.readFile).not.toHaveBeenCalled();
    api.readFile.mockResolvedValue(new Uint8Array(3));
    await expect(pickDrawing('image')).rejects.toThrow('changed');
  });

  it('rejects oversize drops before reading their contents', async () => {
    for (const [ext, limit] of [['csv', 4], ['png', 16]] as const) {
      api.stat.mockResolvedValue({ isFile: true, size: limit * 1024 * 1024 + 1 });
      await expect(readDrop('large.' + ext)).rejects.toThrow('size');
    }
    await expect(readDrop('no.exe')).rejects.toThrow('unsupported');
    expect(api.readFile).not.toHaveBeenCalled();
  });

  it('accepts localized output names and keeps the save dialog in control of the destination', async () => {
    const locales = import.meta.glob('../src/i18n/locales/??-??.ts');
    for (const locale of ['zh-CN', 'zh-TW', 'en-US', 'ja-JP', 'ko-KR']) {
      const { default: { tileArt } } = await locales['../src/i18n/locales/' + locale + '.ts']() as typeof import('@/i18n/locales/zh-CN');
      expect(Object.keys(tileArt.tiles)).toEqual(tiles.map((_, i) => Beads.code(i)));
      expect(Object.keys(tileArt.patterns)).toEqual([...new Set(Beads.stamps.map(s => s.type))]);
      for (const format of ['csv', 'preview', 'plan'] as const) {
        const name = exportName({ w: 1, h: 160 }, format, k => k === 'title' ? tileArt.title : tileArt.filename[format]);
        const blob = new Blob(['data'], { type: format === 'csv' ? 'text/csv' : 'image/png' });
        api.save.mockResolvedValueOnce(null);
        await expect(saveDrawing(name, blob)).resolves.toBe(false);
      }
    }
    expect(api.writeFile).not.toHaveBeenCalled();
  });

  it('rejects unsafe names, invalid dimensions, wrong MIME and incorrect extensions', async () => {
    const blob = new Blob(['data'], { type: 'image/png' });
    for (const name of ['../拼豆设计-1x1-预览.png', 'X:-1x1-Test.png', 'A-0x1-B.png',
      'A-161x1-B.png', 'A-1x1-B.png.exe', 'A-1x1-B.csv']) {
      await expect(saveDrawing(name, blob)).rejects.toThrow();
    }
    expect(api.save).not.toHaveBeenCalled();
    api.save.mockResolvedValueOnce('/tmp/image.csv');
    await expect(saveDrawing('拼豆设计-1x1-预览.png', blob)).rejects.toThrow('extension');
    expect(api.writeFile).not.toHaveBeenCalled();
  });

  it.each([['施工图.png', 'image/png'], ['预览.png', 'image/png'], ['清单.csv', 'text/csv;charset=utf-8']])(
    'writes %s only after the user chooses a destination', async (suffix, type) => {
      const name = '拼豆设计-55x55-' + suffix;
      const blob = new Blob(['abc'], { type });
      api.save.mockResolvedValueOnce(null).mockResolvedValueOnce('/tmp/' + suffix);
      await expect(saveDrawing('../' + name, blob)).rejects.toThrow('export');
      await expect(saveDrawing(name, blob)).resolves.toBe(false);
      expect(api.writeFile).not.toHaveBeenCalled();
      await expect(saveDrawing(name, blob)).resolves.toBe(true);
      expect(api.writeFile).toHaveBeenCalledWith('/tmp/' + suffix, new Uint8Array([97, 98, 99]));
    },
  );
});
