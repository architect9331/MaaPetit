import { readFileSync, readdirSync, statSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { openGuideLink, readDrop, saveDrawing } from '@/utils/tileArtDesktop';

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
  stat: vi.fn(), readFile: vi.fn(), save: vi.fn(), writeFile: vi.fn(), openUrl: vi.fn(),
}));
vi.mock('@tauri-apps/plugin-fs', () => api);
vi.mock('@tauri-apps/plugin-dialog', () => api);
vi.mock('@tauri-apps/plugin-opener', () => api);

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

  it('rejects oversize drops before reading their contents', async () => {
    for (const [ext, limit] of [['csv', 4], ['png', 16]] as const) {
      api.stat.mockResolvedValue({ isFile: true, size: limit * 1024 * 1024 + 1 });
      await expect(readDrop('large.' + ext)).rejects.toThrow('size');
    }
    await expect(readDrop('no.exe')).rejects.toThrow('unsupported');
    expect(api.readFile).not.toHaveBeenCalled();
  });

  it('only opens the two guide links', async () => {
    const links = [...read('index.html').matchAll(/href="(https:[^"]+)"/g)];
    expect(links).toHaveLength(2);
    for (const [, url] of links) await openGuideLink(url);
    await expect(openGuideLink('https://example.com/')).rejects.toThrow('link');
    expect(api.openUrl).toHaveBeenCalledTimes(2);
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
