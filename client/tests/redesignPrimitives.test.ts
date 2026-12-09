import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  resolveExactItemIcon,
  STRUCTURED_ITEM_ALIASES,
  WIKI_ICON_BASE,
  WIKI_ICON_PATH,
} from '../src/components/aggregator/aggregatorIcons';
import { ItemIcon } from '../src/components/ui/ItemIcon';
import { DialogFrame } from '../src/components/ui/DialogFrame';
import { Segmented } from '../src/components/ui/Segmented';
import { KeycapButton } from '../src/components/ui/KeycapButton';
import { computeNextScheduleLabel } from '../src/components/Toolbar';
import {
  clearResourceDirty,
  isResourceDirty,
  markResourceDirty,
  releaseResourceSafely,
  verifyAndFinalizeResourceLoad,
} from '../src/utils/resourceLoadGuard';
import { onAccentColor, resolveCtaColors, type AccentTheme } from '../src/themes';
import cn from '../src/i18n/locales/zh-CN';
import tw from '../src/i18n/locales/zh-TW';
import en from '../src/i18n/locales/en-US';
import ja from '../src/i18n/locales/ja-JP';
import ko from '../src/i18n/locales/ko-KR';

const readAccent = (name: string): AccentTheme =>
  JSON.parse(readFileSync(new URL(`../src/themes/presets/accents/${name}.json`, import.meta.url), 'utf8'));

describe('exact structured item icon resolution (no substring false hits)', () => {
  it('resolves canonical Wiki names and explicit 10-item category/alias fallbacks', () => {
    expect(resolveExactItemIcon('草莓')?.label).toBe('草莓');
    expect(resolveExactItemIcon('粉月季')?.label).toBe('粉月季');
    expect(resolveExactItemIcon('绿色向日葵')?.label).toBe('绿向日葵');

    for (const [alias, target] of Object.entries(STRUCTURED_ITEM_ALIASES)) {
      const resolved = resolveExactItemIcon(alias);
      expect(resolved, alias).toBeDefined();
      expect(resolved?.label).toBe(target);
      expect(resolved?.url).toBe(`/api/aggregator/icon?name=${encodeURIComponent(target)}`);
      expect(resolved?.fallbackUrl.startsWith(WIKI_ICON_BASE)).toBe(true);
      expect(WIKI_ICON_PATH.test(resolved!.fallbackUrl.slice(WIKI_ICON_BASE.length))).toBe(true);
    }
  });

  it('never falls back to substring matching on compound or unknown item names', () => {
    for (const nonExact of ['白桦原木围栏', '奶油草莓甜品柜', '海风贝壳吊灯', '不存在的物品', 'unknown-item']) {
      expect(resolveExactItemIcon(nonExact), nonExact).toBeUndefined();
    }
  });

  it('renders lazy accessible ItemIcon and omits unknown items cleanly', () => {
    const html = renderToStaticMarkup(createElement(ItemIcon, { name: '香槟雏菊', size: 24 }));
    expect(html).toContain('width="24"');
    expect(html).toContain('height="24"');
    expect(html).toContain('loading="lazy"');
    expect(html).toContain('referrerPolicy="no-referrer"');
    expect(html).toContain(encodeURIComponent('淡粉雏菊'));

    expect(renderToStaticMarkup(createElement(ItemIcon, { name: '不存在的物品' }))).toBe('');
    expect(
      renderToStaticMarkup(
        createElement(ItemIcon, {
          name: '不存在的物品',
          fallback: createElement('span', null, 'fallback'),
        }),
      ),
    ).toBe('<span>fallback</span>');
  });
});

describe('shared UI primitives (DialogFrame, Segmented & KeycapButton)', () => {
  it('renders nothing for DialogFrame when closed', () => {
    expect(
      renderToStaticMarkup(
        createElement(DialogFrame, {
          open: false,
          onClose: vi.fn(),
          title: 'Confirm',
          children: createElement('p', null, 'Body'),
        }),
      ),
    ).toBe('');
  });
  it('renders Segmented tabs with active state and optional counts', () => {
    const html = renderToStaticMarkup(
      createElement(Segmented, {
        ariaLabel: 'Mode',
        value: 'free',
        onChange: vi.fn(),
        options: [
          { value: 'free', label: '自由圈定', count: 12 },
          { value: 'unlimited', label: '不限空间' },
        ],
      }),
    );
    expect(html).toContain('role="tablist"');
    expect(html).toContain('aria-selected="true"');
    expect(html).toContain('aria-selected="false"');
    expect(html).toContain('自由圈定');
    expect(html).toContain('12');
  });

  it('shows reset button on KeycapButton only when customized and not recording', () => {
    const defaultHtml = renderToStaticMarkup(
      createElement(KeycapButton, {
        value: 'F9',
        isCustomized: false,
        onStartRecord: vi.fn(),
        onReset: vi.fn(),
        resetTitle: 'Reset',
      }),
    );
    expect(defaultHtml).toContain('F9');
    expect(defaultHtml).not.toContain('aria-label="Reset"');

    const customizedHtml = renderToStaticMarkup(
      createElement(KeycapButton, {
        value: 'Ctrl + Shift + F9',
        isCustomized: true,
        onStartRecord: vi.fn(),
        onReset: vi.fn(),
        resetTitle: 'Reset',
      }),
    );
    expect(customizedHtml).toContain('Ctrl + Shift + F9');
    expect(customizedHtml).toContain('aria-label="Reset"');

    const recordingHtml = renderToStaticMarkup(
      createElement(KeycapButton, {
        value: 'F9',
        recording: true,
        recordingLabel: '请按下按键...',
        isCustomized: true,
        onStartRecord: vi.fn(),
        onReset: vi.fn(),
        resetTitle: 'Reset',
      }),
    );
    expect(recordingHtml).toContain('请按下按键...');
    expect(recordingHtml).not.toContain('aria-label="Reset"');
  });
});

describe('theme CTA derivation across all built-in and custom accents', () => {
  it('uses Classic Dark Option B CTA (#2f6feb with #ffffff text) for quece dark mode', () => {
    const quece = readAccent('quece');
    expect(resolveCtaColors(quece, false)).toEqual({
      bg: '#2563eb',
      hover: '#1d4ed8',
      text: '#ffffff',
    });
    expect(resolveCtaColors(quece, true)).toEqual({
      bg: '#2f6feb',
      hover: '#2660d6',
      text: '#ffffff',
    });
  });

  it.each(['quece', 'petit', 'starlight', 'sakura', 'terracotta', 'violet', 'twilight', 'crimson'])(
    'resolves valid foreground text for %s in both light and dark modes',
    (name) => {
      const accent = readAccent(name);
      for (const isDark of [false, true]) {
        const cta = resolveCtaColors(accent, isDark);
        expect(cta.text).toMatch(/^#(ffffff|16181d)$/);
        expect(onAccentColor(cta.bg)).toBe(cta.text);
      }
    },
  );

  it('picks dark foreground text for bright custom light accents', () => {
    expect(onAccentColor('#fde047')).toBe('#16181d');
    expect(onAccentColor('#1d4ed8')).toBe('#ffffff');
  });
});

describe('five-locale redesign namespace completeness', () => {
  const flatten = (value: object, prefix = ''): Record<string, string> =>
    Object.fromEntries(
      Object.entries(value).flatMap(([key, child]) =>
        typeof child === 'string'
          ? [[prefix + key, child]]
          : Object.entries(flatten(child as object, `${prefix}${key}.`)),
      ),
    );

  it('has identical nonempty keys and interpolation tokens across all five locales', () => {
    const expected = flatten(en.redesign);
    for (const locale of [cn, tw, en, ja, ko]) {
      const current = flatten(locale.redesign);
      expect(Object.keys(current).sort()).toEqual(Object.keys(expected).sort());
      for (const [key, value] of Object.entries(current)) {
        expect(value.trim(), key).not.toBe('');
        expect((value.match(/\{\{\w+\}\}/g) ?? []).sort(), key).toEqual(
          (expected[key].match(/\{\{\w+\}\}/g) ?? []).sort(),
        );
      }
    }
  });

  it('keeps workbenchSaveFailed and newly added redesign keys present across all five locales', () => {
    const requiredKeys = [
      ['common', 'workbenchSaveFailed'],
      ['settings', 'groups', 'gameEnv'],
      ['settings', 'groups', 'behavior'],
      ['settings', 'groups', 'advanced'],
      ['settings', 'groups', 'about'],
      ['settings', 'resetAllHotkeys'],
      ['settings', 'resetPageDefault'],
      ['settings', 'resetGeneralToggles'],
      ['settings', 'resetGeneralTogglesDone'],
      ['settings', 'searchPlaceholder'],
      ['settings', 'navLabel'],
      ['settings', 'defaultResource'],
      ['resource', 'incompatibleController'],
      ['resource', 'webuiHotSwitchUnsupported'],
      ['mirrorChyan', 'downloadAndInstall'],
      ['mirrorChyan', 'installUpdateTitle'],
      ['mirrorChyan', 'installUpdateDesc'],
      ['mirrorChyan', 'installLater'],
      ['mirrorChyan', 'installAndRestart'],
      ['mirrorChyan', 'sourceMirror'],
      ['mirrorChyan', 'sourceGithub'],
      ['mirrorChyan', 'viewReleaseNotes'],
      ['mirrorChyan', 'hideReleaseNotes'],
      ['webserver', 'restartHintShort'],
      ['versionWarning', 'downloadFullPackage'],
      ['versionWarning', 'dismiss'],
      ['vcredist', 'manualDownload'],
      ['firstRun', 'groupCookingTitle'],
      ['firstRun', 'connectTitle'],
      ['firstRun', 'hdrAutoDesc'],
      ['firstRun', 'hdrOffDesc'],
      ['extraSettings', 'proxyAndMirrorsTitle'],
    ] as const;

    for (const locale of [cn, tw, en, ja, ko]) {
      for (const pathParts of requiredKeys) {
        let cur: unknown = locale;
        for (const p of pathParts) {
          cur = (cur as Record<string, unknown>)[p];
        }
        expect(typeof cur, pathParts.join('.')).toBe('string');
        expect((cur as string).trim(), pathParts.join('.')).not.toBe('');
      }
    }
  });
});

describe('computeNextScheduleLabel', () => {
  it('picks the next upcoming trigger respecting local weekday and current time', () => {
    // 2026-12-09 is Wednesday (getDay() === 3), 10:00 local time
    const wed10am = new Date(2026, 11, 9, 10, 0, 0, 0);

    // 08:00 already passed today, so 18:00 today must be selected
    expect(
      computeNextScheduleLabel(
        [{ enabled: true, weekdays: [3], times: ['08:00', '18:00'] }],
        wed10am,
      ),
    ).toBe('18:00');

    // Policy A on Friday (5) 15:00 vs Policy B on Wed (3) & Thu (4) 08:00 -> Thu 08:00 must beat Fri 15:00
    expect(
      computeNextScheduleLabel(
        [
          { enabled: true, weekdays: [5], times: ['15:00'] },
          { enabled: true, weekdays: [3, 4], times: ['08:00'] },
        ],
        wed10am,
      ),
    ).toBe('08:00');

    // Policy on Friday (5) vs Policy on Thursday (4) -> Thursday 09:30 comes sooner than Friday 06:00
    expect(
      computeNextScheduleLabel(
        [
          { enabled: true, weekdays: [5], times: ['06:00'] },
          { enabled: true, weekdays: [4], times: ['09:30'] },
        ],
        wed10am,
      ),
    ).toBe('09:30');

    // Disabled or empty policies return null
    expect(
      computeNextScheduleLabel([{ enabled: false, weekdays: [3], times: ['12:00'] }], wed10am),
    ).toBeNull();
    expect(computeNextScheduleLabel([], wed10am)).toBeNull();
  });
});

describe('verifyAndFinalizeResourceLoad', () => {
  it('marks instance dirty on WebUI partial load (1/2 IDs) so subsequent package mixing is blocked', async () => {
    const id = 'test-webui-partial';
    clearResourceDirty(id);
    const destroy = vi.fn().mockResolvedValue(undefined);
    const outcome = await verifyAndFinalizeResourceLoad({
      instanceId: id,
      requestedPathCount: 2,
      resIds: [101],
      waitForResult: async () => 'succeeded',
      isDesktopRuntime: false,
      destroyResource: destroy,
    });
    expect(outcome).toEqual({ ok: false, dirty: true });
    expect(isResourceDirty(id)).toBe(true);
    expect(destroy).not.toHaveBeenCalled();
    clearResourceDirty(id);
  });

  it('rejects 0/2 and 1/2 IDs on unloaded start and keeps dirty when desktop destroy fails', async () => {
    const idZero = 'test-zero-ids';
    clearResourceDirty(idZero);
    const zeroOutcome = await verifyAndFinalizeResourceLoad({
      instanceId: idZero,
      requestedPathCount: 2,
      resIds: [],
      waitForResult: async () => 'succeeded',
      isDesktopRuntime: true,
      destroyResource: vi.fn(),
    });
    expect(zeroOutcome).toEqual({ ok: false, dirty: false });

    const idFailDestroy = 'test-desktop-destroy-fail';
    clearResourceDirty(idFailDestroy);
    const failDestroyOutcome = await verifyAndFinalizeResourceLoad({
      instanceId: idFailDestroy,
      requestedPathCount: 2,
      resIds: [201],
      waitForResult: async () => 'succeeded',
      isDesktopRuntime: true,
      destroyResource: vi.fn().mockRejectedValue(new Error('destroy failed')),
    });
    expect(failDestroyOutcome).toEqual({ ok: false, dirty: true });
    expect(isResourceDirty(idFailDestroy)).toBe(true);
    clearResourceDirty(idFailDestroy);

    const idClean = 'test-desktop-clean-release';
    clearResourceDirty(idClean);
    const cleanDestroy = vi.fn().mockResolvedValue(undefined);
    const cleanOutcome = await verifyAndFinalizeResourceLoad({
      instanceId: idClean,
      requestedPathCount: 2,
      resIds: [301, 302],
      waitForResult: async (rid) => (rid === 301 ? 'succeeded' : 'failed'),
      isDesktopRuntime: true,
      destroyResource: cleanDestroy,
    });
    expect(cleanOutcome).toEqual({ ok: false, dirty: false });
    expect(cleanDestroy).toHaveBeenCalledWith(idClean);
    expect(isResourceDirty(idClean)).toBe(false);

    const okOutcome = await verifyAndFinalizeResourceLoad({
      instanceId: idClean,
      requestedPathCount: 2,
      resIds: [401, 402],
      waitForResult: async () => 'succeeded',
      isDesktopRuntime: true,
      destroyResource: vi.fn(),
    });
    expect(okOutcome).toEqual({ ok: true, dirty: false });
  });

  it('isolates per-instance locks across multiple tabs and preserves A when B is locked and released', async () => {
    const store = new Map<string, string>();
    const prevStorage = globalThis.localStorage;
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
        removeItem: (k: string) => store.delete(k),
      },
    });
    try {
      // Tab 1 locks A via WebUI partial load
      await verifyAndFinalizeResourceLoad({
        instanceId: 'inst-A',
        requestedPathCount: 2,
        resIds: [501],
        waitForResult: async () => 'succeeded',
        isDesktopRuntime: false,
        destroyResource: vi.fn(),
      });
      expect(isResourceDirty('inst-A')).toBe(true);

      // Tab 2 locks B independently; A must NOT be overwritten
      markResourceDirty('inst-B');
      expect(isResourceDirty('inst-A')).toBe(true);
      expect(isResourceDirty('inst-B')).toBe(true);

      // Tab 2 releases B; A must remain protected
      await releaseResourceSafely('inst-B', async () => undefined);
      expect(isResourceDirty('inst-B')).toBe(false);
      expect(isResourceDirty('inst-A')).toBe(true);

      // Failed destroy on A keeps A locked and throws so caller aborts createInstance
      const createMock = vi.fn();
      let failed = false;
      try {
        await releaseResourceSafely('inst-A', async () => {
          throw new Error('destroy A failed');
        });
        createMock();
      } catch {
        failed = true;
      }
      expect(failed).toBe(true);
      expect(createMock).not.toHaveBeenCalled();
      expect(isResourceDirty('inst-A')).toBe(true);

      // Confirmed release unlocks A
      await releaseResourceSafely('inst-A', async () => undefined);
      expect(isResourceDirty('inst-A')).toBe(false);
    } finally {
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: prevStorage,
      });
    }
  });

  it('keeps local dirty lock when localStorage.getItem works but setItem throws QuotaExceededError', async () => {
    const store = new Map<string, string>();
    const prevStorage = globalThis.localStorage;
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: () => {
          throw new Error('QuotaExceededError');
        },
        removeItem: (k: string) => store.delete(k),
      },
    });
    try {
      const id = 'inst-quota';
      clearResourceDirty(id);
      await expect(
        releaseResourceSafely(id, async () => {
          throw new Error('destroy failed');
        }),
      ).rejects.toThrow('destroy failed');
      expect(isResourceDirty(id)).toBe(true);

      await releaseResourceSafely(id, async () => undefined);
      expect(isResourceDirty(id)).toBe(false);
    } finally {
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: prevStorage,
      });
    }
  });

  it('preserves persisted dirty lock when subsequent localStorage.getItem throws SecurityError, and syncs cross-tab clear', async () => {
    const store = new Map<string, string>();
    let blockRead = false;
    const prevStorage = globalThis.localStorage;
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => {
          if (blockRead) throw new Error('SecurityError');
          return store.get(k) ?? null;
        },
        setItem: (k: string, v: string) => store.set(k, v),
        removeItem: (k: string) => store.delete(k),
      },
    });
    try {
      const id = 'inst-read-error';
      clearResourceDirty(id);
      markResourceDirty(id);
      expect(isResourceDirty(id)).toBe(true);

      // Subsequent storage read failure must NOT silently unlock a known dirty instance
      blockRead = true;
      expect(isResourceDirty(id)).toBe(true);

      // Another tab clears the lock while storage is readable again; cache updates to false
      blockRead = false;
      store.delete(`maapetit.dirtyResource.${id}`);
      expect(isResourceDirty(id)).toBe(false);

      // Subsequent read error after confirmed clear stays false
      blockRead = true;
      expect(isResourceDirty(id)).toBe(false);
    } finally {
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: prevStorage,
      });
    }
  });

  it('ignores stale cross-tab storage clear events after a newer local lock, even when reads later fail', async () => {
    const store = new Map<string, string>();
    let blockRead = false;
    const storageListeners: Array<(event: Partial<StorageEvent>) => void> = [];
    const prevStorage = globalThis.localStorage;
    const prevWindow = (globalThis as { window?: unknown }).window;

    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => {
          if (blockRead) throw new Error('SecurityError');
          return store.get(k) ?? null;
        },
        setItem: (k: string, v: string) => store.set(k, v),
        removeItem: (k: string) => store.delete(k),
      },
    });
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        addEventListener: (type: string, cb: (event: Partial<StorageEvent>) => void) => {
          if (type === 'storage') storageListeners.push(cb);
        },
      },
    });

    try {
      vi.resetModules();
      const guard = await import('../src/utils/resourceLoadGuard');
      const id = 'inst-stale-event';
      const key = `maapetit.dirtyResource.${id}`;

      // 1. Remote tab clears lock (event delayed), then local tab writes a fresh lock
      store.delete(key);
      guard.markResourceDirty(id);
      expect(store.get(key)).toBe('1');
      expect(guard.isResourceDirty(id)).toBe(true);

      // 2. Delayed stale clear event arrives while storage is readable -> re-reads live '1'
      expect(storageListeners.length).toBeGreaterThan(0);
      storageListeners.forEach((fn) => fn({ key, newValue: null }));

      // 3. Subsequent read failure must still keep instance locked
      blockRead = true;
      expect(guard.isResourceDirty(id)).toBe(true);

      // 4. Even if another stale clear event arrives during read failure, keep locked
      storageListeners.forEach((fn) => fn({ key, newValue: null }));
      expect(guard.isResourceDirty(id)).toBe(true);
    } finally {
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: prevStorage,
      });
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        Object.defineProperty(globalThis, 'window', {
          configurable: true,
          value: prevWindow,
        });
      }
      vi.resetModules();
    }
  });
});
