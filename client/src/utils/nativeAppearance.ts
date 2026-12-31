import { useEffect, useState } from 'react';
import { isTauri, detectPlatform } from './paths';
import { loggers } from './logger';

const log = loggers.app;

const DARK_QUERY = '(prefers-color-scheme: dark)';

type Appearance = 'light' | 'dark';

/**
 * 已同步给原生窗口的外观。`null` 表示外观交还系统（「跟随系统」主题），`'unsynced'` 表示
 * 还没同步过或上次同步失败。
 */
let synced: Appearance | null | 'unsynced' = 'unsynced';

/**
 * 强制窗口外观之前读到的真实系统外观。
 *
 * 把 `NSApplication.appearance` 强制成具体明暗后，WebView 的 `prefers-color-scheme` 也会
 * 跟着变成那个值，`matchMedia` 就读不到用户的系统设置了，必须先把真实值记下来。
 *
 * 固定期间系统外观仍可能变化，而 `matchMedia` 此时只会报出我们强制进去的值，事件也未必派发。
 * 因此 `releaseNativeWindowAppearance()` 会重新查询并刷新这里，不依赖事件。
 */
let realSystemPrefersDark: boolean | null = null;

function mediaPrefersDark(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(DARK_QUERY).matches
    : false;
}

/** 当前是否处于强制固定外观的状态。 */
function isForced(): boolean {
  return synced === 'light' || synced === 'dark';
}

/**
 * 用户的系统外观，不受被强制过的窗口外观影响。
 *
 * 「跟随系统」主题必须用它来解析：直接读 `matchMedia` 会读到上一步刚强制进去的外观，
 * 于是从「深色」切回「跟随系统」时会先套用深色、等原生外观交还后才纠正，中间闪一下。
 */
export function systemAppearance(): Appearance {
  const dark = isForced() && realSystemPrefersDark !== null ? realSystemPrefersDark : mediaPrefersDark();
  return dark ? 'dark' : 'light';
}

/**
 * 同步序号：快速连续切换时，只有最后一次请求的失败才允许把状态改回未同步，
 * 否则先发出的旧请求失败回调会把后发出的成功状态覆盖掉。
 */
let requestSeq = 0;

/**
 * 同步失败标记：原生外观可能停在与应用相反的外观上，此时才需要 CSS 提高不透明度兜底。
 * 正常情况下系统材质是真材质，不打这个标记。
 */
function setFallbackActive(active: boolean): void {
  if (typeof document === 'undefined') return;
  if (active) document.documentElement.dataset.mpAppearanceFallback = '';
  else delete document.documentElement.dataset.mpAppearanceFallback;
}

/**
 * macOS 的窗口毛玻璃由 `NSVisualEffectView` 绘制，材质跟随 `NSApplication.appearance`，
 * 与 DOM 上的 `dark` class 无关。未设置时 `NSAppearance` 为 nil，即跟随系统外观，于是应用
 * 切到深色后，浮岛外框与间隙里露出的那层毛玻璃仍是系统外观。
 *
 * 这里把应用外观同步给原生窗口（macOS 上是 app-wide 的 `NSApplication.setAppearance`），
 * 毛玻璃、原生右键菜单与系统对话框随之一致。Windows 的 Mica 由 `set_main_canvas` 负责，
 * Linux 由 GTK 合成器负责，因此只在 macOS 生效。
 *
 * `mode` 为 `null` 表示交还系统外观，对应「跟随系统」主题。
 * 返回的 promise 仅用于测试与需要等待同步完成的调用方。
 */
export function syncNativeWindowAppearance(mode: Appearance | null): Promise<void> {
  if (!isTauri() || detectPlatform() !== 'macos') return Promise.resolve();
  if (synced === mode) return Promise.resolve();
  // 交还系统外观后 `matchMedia` 重新变得可信，缓存的旧值必须作废，否则下次强制前会沿用
  // 用户在中间改过的系统外观之前读到的值。
  if (mode === null) realSystemPrefersDark = null;
  else if (realSystemPrefersDark === null) realSystemPrefersDark = mediaPrefersDark();
  synced = mode;
  const seq = ++requestSeq;
  return import('@tauri-apps/api/window')
    .then(({ getCurrentWindow }) => getCurrentWindow().setTheme(mode))
    .then(() => {
      // 同步成功后应用与系统外观一致，真材质不需要任何反色兜底。
      if (seq === requestSeq) setFallbackActive(false);
    })
    .catch((err) => {
      // 失败时回到未同步状态，下次主题变化重试，而不是永久跳过。
      // 只有仍是最新请求时才回滚，避免旧请求的失败覆盖后续成功切换的结果。
      if (seq === requestSeq) {
        synced = 'unsynced';
        setFallbackActive(true);
      }
      log.warn('同步窗口外观失败:', err);
    });
}

/**
 * 订阅者：释放固定后 `matchMedia` 未必派发 `change` 事件（强制前后可能都是同一个值），
 * 设置页的系统球预览因此可能停在旧外观。这里在释放完成后主动通知一次。
 */
const appearanceListeners = new Set<() => void>();

function notifyAppearanceListeners(): void {
  for (const listener of [...appearanceListeners]) listener();
}

/** 订阅系统外观推送，返回取消订阅函数。`useSystemAppearance` 与测试共用这个入口。 */
export function subscribeSystemAppearance(listener: () => void): () => void {
  appearanceListeners.add(listener);
  return () => {
    appearanceListeners.delete(listener);
  };
}

/**
 * 把外观交还系统，并在 IPC 完成后返回真实的系统外观。
 *
 * 固定期间若系统外观变了，`matchMedia` 只会报出被强制进去的值，而且解除固定前后 WebView
 * 的 `prefers-color-scheme` 可能都是同一个值，`change` 事件不会派发。因此这里在解除后主动
 * 重查一次，调用方据此重应用主题，不依赖事件必然到来。
 *
 * 必须等 `setTheme(null)` 完成后再读：`setTheme` 是异步 IPC，调用后立刻读 `matchMedia`
 * 拿到的仍是旧强制外观，调用方会把已经切回正确的主题反向覆写，产生二次闪烁。
 */
export async function releaseNativeWindowAppearance(): Promise<Appearance> {
  await syncNativeWindowAppearance(null);
  realSystemPrefersDark = null;
  const appearance = mediaPrefersDark() ? 'dark' : 'light';
  notifyAppearanceListeners();
  return appearance;
}

/** 订阅系统外观变化，供需要预览「跟随系统」结果的界面使用。 */
export function useSystemAppearance(): Appearance {
  const [appearance, setAppearance] = useState<Appearance>(systemAppearance);
  useEffect(() => {
    const sync = () => setAppearance(systemAppearance());
    sync();
    const unsubscribe = subscribeSystemAppearance(sync);
    const media = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(DARK_QUERY)
      : null;
    media?.addEventListener('change', sync);
    return () => {
      unsubscribe();
      media?.removeEventListener('change', sync);
    };
  }, []);
  return appearance;
}
