import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { FileInput } from '@/components/FormControls';
import { openScreenshotFolder } from '@/utils/screenshotFolder';

const mock = vi.hoisted(() => ({ desktop: true, mkdir: vi.fn(), open: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => mock.desktop, invoke: async () => '/app' }));
vi.mock('@tauri-apps/api/path', () => ({ homeDir: async () => '/home/test', resolve: (...parts: string[]) => posix.resolve(...parts) }));
vi.mock('@tauri-apps/plugin-fs', () => ({ mkdir: mock.mkdir }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn() }));
vi.mock('@/utils/paths', () => ({ openDirectory: mock.open }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

beforeEach(() => { mock.desktop = true; vi.clearAllMocks(); });

it.each([
  ['Cooking', 'AutoCook_MiracleFeastScreenshotDir', 'config/cooking_screenshots/miracle_feast'],
  ['Fishing', 'CoastalFishing_RadiantScreenshotDir', 'config/fishing_screenshots'],
])('opens the default %s screenshot folder when blank', async (file, key, folder) => {
  const data = JSON.parse(readFileSync(new URL(`../../tasks/${file}.json`, import.meta.url), 'utf8'));
  const input = data.option[key].inputs[0];
  expect(input.input_type).toBe('directory');
  await openScreenshotFolder('   ', input.placeholder);
  expect(mock.mkdir).toHaveBeenCalledWith('/app/' + folder, { recursive: true });
  expect(mock.open).toHaveBeenCalledWith('/app/' + folder);
});

it.each([[' photos/鱼获 ', '/app/photos/鱼获'], ['/tmp/a b', '/tmp/a b'], ['~/fish', '/home/test/fish']])(
  'opens the configured location %s', async (value, expected) => {
    await openScreenshotFolder(value, 'unused');
    expect(mock.open).toHaveBeenCalledWith(expected);
  },
);

it('never opens a file or inaccessible folder after mkdir fails', async () => {
  mock.mkdir.mockRejectedValueOnce(new Error('not a directory'));
  await expect(openScreenshotFolder('file.txt', 'unused')).rejects.toThrow();
  expect(mock.open).not.toHaveBeenCalled();
});

it('keeps Browse, exposing Open only for desktop screenshot directories', () => {
  const render = (directory: boolean) => renderToStaticMarkup(createElement(FileInput, {
    value: '', onChange: vi.fn(), directory, screenshotFolder: 'config/test',
  }));
  expect(render(true)).toContain('silentUpdate.openDirectory');
  expect(render(true)).toContain('action.browse');
  expect(render(false)).not.toContain('silentUpdate.openDirectory');
  mock.desktop = false;
  expect(render(true)).not.toContain('silentUpdate.openDirectory');
});
