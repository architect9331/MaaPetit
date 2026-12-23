/**
 * 用系统原生文件选择框读取用户选择的文件。
 *
 * Windows 上提升权限的 WebView2 不支持 HTML `<input type="file">` 的
 * 文件选择框（点击没有反应）。Tauri 原生对话框不受这个限制，因此桌面端
 * 的文件导入统一走这里；浏览器里仍由调用方使用普通的 file input。
 */

export interface NativeFileFilter {
  name: string;
  extensions: string[];
}

export interface NativeFilePickerOptions {
  multiple?: boolean;
  filters?: NativeFileFilter[];
}

export function basename(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, '');
  return trimmed.split(/[\\/]/).pop() || 'file';
}

/**
 * 打开桌面原生打开框并返回 File 对象（与 <input type="file"> 的 files 对等）。
 * 用户取消时返回空数组；对话框本身打不开或读取失败会抛出错误，由调用方提示。
 */
export async function pickNativeFiles(options: NativeFilePickerOptions = {}): Promise<File[]> {
  const [{ open }, fs] = await Promise.all([
    import('@tauri-apps/plugin-dialog'),
    import('@tauri-apps/plugin-fs'),
  ]);
  const selected = await open({
    multiple: Boolean(options.multiple),
    directory: false,
    ...(options.filters?.length ? { filters: options.filters } : {}),
  });
  if (!selected) return [];
  const paths = Array.isArray(selected) ? selected : [selected];
  return Promise.all(
    paths.map(async (path) => {
      const bytes = await fs.readFile(path);
      let lastModified = Date.now();
      try {
        const info = await fs.stat(path);
        if (info.mtime) lastModified = info.mtime.getTime();
      } catch {
        // 修改时间只影响列表排序/展示；读取成功时不让可选元数据阻断导入。
      }
      return new File([bytes], basename(path), { lastModified });
    }),
  );
}
