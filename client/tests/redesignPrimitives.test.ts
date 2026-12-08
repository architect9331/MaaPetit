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
});
