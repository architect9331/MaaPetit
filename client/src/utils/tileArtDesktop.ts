const types = new Map([
  ['png', 'image/png'], ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'],
  ['webp', 'image/webp'], ['gif', 'image/gif'], ['bmp', 'image/bmp'],
  ['avif', 'image/avif'], ['csv', 'text/csv'],
]);

type ImportKind = 'image' | 'csv';

// WebView2's HTML file input can silently fail in an elevated Windows app.
// Only a path returned by the native picker (or a native drop) reaches readFile.
export async function pickDrawing(kind: ImportKind) {
  const { open } = await import('@tauri-apps/plugin-dialog');
  const csv = kind === 'csv';
  const path = await open({
    multiple: false,
    directory: false,
    filters: [{
      name: csv ? 'CSV' : 'Images',
      extensions: csv ? ['csv'] : [...types.keys()].filter(ext => ext !== 'csv'),
    }],
  });
  return path ? readDrop(path, kind) : null;
}

export async function readDrop(path: string, kind?: ImportKind) {
  const name = path.split(/[\\/]/).pop() ?? '';
  const type = types.get(name.slice(name.lastIndexOf('.') + 1).toLowerCase());
  if (!type || !name.includes('.')) throw new Error('unsupported');
  if (kind && (type === 'text/csv') !== (kind === 'csv')) throw new Error('unsupported');
  const limit = (type === 'text/csv' ? 4 : 16) * 1024 * 1024;
  const { stat, readFile } = await import('@tauri-apps/plugin-fs');
  const info = await stat(path);
  if (!info.isFile || info.size <= 0 || info.size > limit) throw new Error('size');
  const bytes = await readFile(path);
  if (bytes.byteLength !== info.size) throw new Error('changed');
  return new File([new Uint8Array(bytes)], name, { type });
}

export async function saveDrawing(name: unknown, blob: unknown) {
  // Accept a generated display name only. The save dialog supplies the output path.
  const match = typeof name === 'string' && /^([\p{L}][\p{L} ]{0,47})-([1-9]\d{0,2})x([1-9]\d{0,2})-([\p{L}]{1,24})\.(csv|png)$/u.exec(name);
  if (!match || +match[2] > 160 || +match[3] > 160 || !(blob instanceof Blob) || !blob.size) throw new Error('export');
  const csv = match[5] === 'csv';
  const ext = csv ? 'csv' : 'png';
  if (blob.type.split(';')[0] !== (csv ? 'text/csv' : 'image/png')
    || blob.size > (csv ? 4 : 128) * 1024 * 1024) throw new Error('format');
  const { save } = await import('@tauri-apps/plugin-dialog');
  const path = await save({ defaultPath: match[0], filters: [{ name: ext.toUpperCase(), extensions: [ext] }] });
  if (!path) return false;
  if (!path.toLowerCase().endsWith('.' + ext)) throw new Error('extension');
  const { writeFile } = await import('@tauri-apps/plugin-fs');
  await writeFile(path, new Uint8Array(await blob.arrayBuffer()));
  return true;
}
