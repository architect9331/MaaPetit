import { readFileSync, readdirSync, statSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { pickDrawing, readDrop, saveDrawing } from '@/utils/tileArtDesktop';

const publicRoot = new URL('../public/petitbeads/', import.meta.url);
const read = (name: string) => readFileSync(new URL(name, publicRoot), 'utf8');

describe('embedded PetitBeads planner', () => {
  it('ships the original entry point and all of its local scripts and styles', () => {
    const html = read('index.html');
    const references = [...html.matchAll(/(?:src|href)="([^":]+\.(?:css|js|svg))"/g)];
    expect(references).toHaveLength(7);
    for (const [, asset] of references) {
      expect(read(asset).length).toBeGreaterThan(0);
    }
    expect(html).toContain('施工图纸 PNG');
    expect(html).toContain('效果预览 PNG');
    expect(html).toContain('逐格清单 CSV');
    expect(html).toContain('type="button" class="primary" id="generate"');
    expect(read('app.js')).toContain("$('#generate').onclick = refreshPreview");
    expect(html).not.toContain('PetitBeads');
    expect(html).not.toContain('落日双峰');
    expect(html).toMatch(/id="width"[^>]+value="55"/);
    expect(html).toMatch(/id="height"[^>]+value="55"/);
    expect(html).toContain('value="both" checked');
    expect(html).toContain('id="export" disabled');
    expect([...html.matchAll(/data-light="([^"]+)"/g)].map(match => match[1])).toEqual(['sun', 'soft']);
    expect(readdirSync(publicRoot)).not.toContain('example.js');
    expect(statSync(new URL('../favicon.png', publicRoot)).size).toBeGreaterThan(0);
    const bytes = readdirSync(publicRoot).reduce((n, name) => n + statSync(new URL(name, publicRoot)).size, 0);
    expect(bytes).toBeLessThan(150 * 1024);
  });

  it('keeps the stamp toggle outside the lighting menu and explains the size limits inline', () => {
    const html = read('index.html');
    expect(html).toMatch(/id="grid"[^]*id="prints"[^]*id="lighting"/);
    expect(html).toContain('aria-describedby="sizeTip"');
    expect(html).toMatch(/id="sizeTip"[^]*游戏内计划铺设的最大可用面积[^]*1–160/);
    expect(html).toContain('游戏素材版权归游戏官方所有');
    expect(html.match(/<dialog id="guide">[^]*?<\/dialog>/)?.[0]).not.toContain('<a ');
  });

  it('rounds the other dimension from original pixels and leaves overflow detectable', () => {
    const { proportionalSize } = runInNewContext(read('engine.js') + '\nBeads');
    expect(proportionalSize(55, 1920, 1080)).toBe(31);
    expect(proportionalSize(55, 1080, 1920)).toBe(98);
    expect(proportionalSize(1, 200, 1)).toBe(1);
    expect(proportionalSize(90, 9, 16)).toBe(160);
    expect(proportionalSize(100, 9, 16)).toBe(178);
  });

  it('keeps cells selectable in the fixed perspective preview', () => {
    const code = ['tiles.js', 'engine.js', 'terrain.js', 'render.js'].map(read).join('\n');
    const { project } = runInNewContext(code + '\nDrawing');
    const screen = project({ w: 81, h: 52 }, 850, 500, true, 2.3, { x: 44, y: -85 });
    for (const [x, y] of [[0, 0], [81, 0], [0, 52], [81, 52], [39.5, 27.5]]) {
      const [col, row] = screen.inverse(...screen.point(x, y));
      expect(col).toBeCloseTo(x);
      expect(row).toBeCloseTo(y);
    }
  });

  it('highlights the union of selected tiles and stamps across orientations and layers', () => {
    const masked: number[] = [];
    const context = {
      fillStyle: '',
      fillRect(x: number, _y: number, width: number) {
        if (this.fillStyle === '#f2f7f2d9') masked.push(x / width);
      },
      fillText() {}, save() {}, translate() {}, scale() {}, beginPath() {},
      moveTo() {}, lineTo() {}, stroke() {}, restore() {},
    };
    const document = { createElement: () => ({ getContext: () => context }) };
    const code = ['engine.js', 'render.js'].map(read).join('\n');
    const { raster } = runInNewContext(code + '\nDrawing', { document });
    const model = { w: 5, h: 1, cells: [
      { tile: 0, stamp: -1 }, { tile: 1, stamp: -1 }, { tile: 2, stamp: 0 },
      { tile: 0, stamp: 1 }, { tile: 2, stamp: -1 },
    ] };
    const selected = new Set<string | number>();
    const dimmed = (layer = 'all') => {
      masked.length = 0;
      raster(model, true, selected, layer);
      return masked;
    };
    expect(dimmed()).toEqual([]);
    selected.add(0).add(1);
    expect(dimmed()).toEqual([2, 4]);
    selected.add('绿茵直线印花');
    expect(dimmed()).toEqual([4]);
    expect(dimmed('tile')).toEqual([2, 4]);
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
    const code = ['tiles.js', 'engine.js', 'terrain.js', 'render.js'].map(read).join('\n');
    await runInNewContext(code + '\nDrawing.load()', { document, Image });
    expect(crops).toHaveLength(29);
    for (const [w, h, x, y, width, height] of crops) {
      expect(width + 2 * x).toBe(w);
      expect(height + 2 * y).toBe(h);
    }
  });

  it('uses the square red brick texture for the sidebar entry between album and statistics', () => {
    const sidebar = read('../../src/components/shell/DesktopSidebar.tsx');
    expect(sidebar).toMatch(/page: 'album'[^]*page: 'tileArt'.*iconSrc: GAME_ICONS.tileArt[^]*page: 'statistics'/);
    const icon = readFileSync(new URL('../../src/assets/icons/nav-tile-art.webp', publicRoot));
    const texture = runInNewContext(read('tiles.js') + "\ntiles.find(tile => tile.name === '波纹红砖路').tex");
    expect(texture).toBe('data:image/webp;base64,' + icon.toString('base64'));
  });

  it('exports the original coordinates, materials and stamp direction', () => {
    const csv = runInNewContext(read('tiles.js') + '\n' + read('engine.js') + '\n' + `
      const bounds = Beads.fit(2, 1, 2, 1);
      const pixels = new Uint8ClampedArray(72);
      for (let y = 0; y < 3; y++) {
        for (let x = 0; x < 3; x++) pixels.set([255, 255, 255, 255], (y * 6 + x) * 4);
      }
      const plan = Beads.build(pixels, bounds, { w: 2, h: 1, mode: 'stamp', base: 26, ids: [] });
      Beads.writeCSV(plan, tiles);
    `);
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

  it.each([['施工图.png', 'image/png'], ['预览.png', 'image/png'], ['清单.csv', 'text/csv;charset=utf-8']])(
    'writes %s only after the user chooses a destination', async (suffix, type) => {
      const name = '地砖设计图-55x55-' + suffix;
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
