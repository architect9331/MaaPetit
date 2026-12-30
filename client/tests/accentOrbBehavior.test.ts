import { act, createElement, type ComponentProps } from 'react';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AccentOrbGrid } from '@/components/settings/basic/AccentOrbGrid';
import {
  applyTheme,
  getAccentInfoList,
  resolveAccentColors,
  type AccentInfo,
  type CustomAccent,
} from '../src/themes';
import { makeWorkbenchDom, WorkbenchElement, WorkbenchEvent } from './stubs/workbenchDom';

const baseAccents: AccentInfo[] = [
  { name: 'quece', label: 'Quece', color: '#58b2fa', secondary: '#f49ca9' },
  { name: 'petit', label: 'Petit', color: '#6f9b72', secondary: '#d7c39b' },
  { name: 'linden', label: 'Linden', color: '#b77a55', secondary: '#f0d2b4' },
];

const customAccent: CustomAccent = {
  id: 'custom-one-id',
  name: 'custom-one',
  label: { 'zh-CN': '自定义一', 'en-US': 'Custom One' },
  colors: { default: '#123456', hover: '#234567', light: '#eeeeee', lightDark: '#111111' },
};

const customInfo: AccentInfo = {
  name: customAccent.name,
  label: 'Custom One',
  color: customAccent.colors.default,
  isCustom: true,
};

let dom: ReturnType<typeof makeWorkbenchDom>;
let root: Root;
const onSelect = vi.fn();
const onAdd = vi.fn();
const onEdit = vi.fn();
const onDelete = vi.fn();
const onReorder = vi.fn();

function makeGrid(props: Partial<ComponentProps<typeof AccentOrbGrid>> = {}) {
  return createElement(AccentOrbGrid, {
    accents: baseAccents,
    customAccents: [],
    selected: 'petit',
    mode: 'light',
    onSelect,
    onAdd,
    onEdit,
    onDelete,
    onReorder,
    ...props,
  });
}

const radios = () =>
  dom.document.body.elements('button').filter((element) => element.getAttribute('role') === 'radio');
const addButton = () =>
  dom.document.body.elements('button').find((element) => element.className.includes('mp-accent-orb-add'))!;
const radioGroup = () =>
  dom.document.body.elements('div').find((element) => element.getAttribute('role') === 'radiogroup')!;
const tabStopNames = () =>
  radios().filter((element) => element.tabIndex === 0).map((element) => element.getAttribute('aria-label'));

beforeEach(async () => {
  vi.clearAllMocks();
  dom = makeWorkbenchDom();
  const { document } = dom;
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('document', document);
  vi.stubGlobal('HTMLElement', WorkbenchElement);
  vi.stubGlobal(
    'window',
    Object.assign(document.defaultView, {
      __TAURI__: {},
      innerWidth: 800,
      innerHeight: 600,
      requestAnimationFrame: dom.scheduleFrame,
      cancelAnimationFrame: dom.cancelFrame,
    }),
  );
  const { createRoot } = await import('react-dom/client');
  root = createRoot(document.body.appendChild(document.createElement('div')) as unknown as HTMLElement);
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

describe('accent orb grid interaction', () => {
  it('keeps add as a regular tab stop outside the radiogroup', async () => {
    await act(async () => {
      root.render(makeGrid());
    });
    const choices = radios();
    expect(choices).toHaveLength(3);
    expect(choices.map((element) => element.getAttribute('tabindex'))).toEqual(['-1', '0', '-1']);

    const add = addButton();
    expect(add.getAttribute('role')).toBeNull();
    expect(add.getAttribute('aria-checked')).toBeNull();
    expect(add.getAttribute('tabindex')).toBeNull();
    expect(add.tabIndex).toBe(0);
    expect(radioGroup().elements('button')).toEqual(choices);
    expect(radioGroup().elements('button').includes(add)).toBe(false);

    const tabStops = dom.document.body
      .elements('button')
      .filter((element) => element.tabIndex >= 0);
    expect(tabStops).toEqual([choices[1], add]);
    await act(async () => add.click());
    expect(onAdd).toHaveBeenCalledTimes(1);
  });

  it('moves the roving tab stop by accent name and never into the add button', async () => {
    await act(async () => {
      root.render(makeGrid());
    });
    const current = radios()[1];
    current.focus();
    await act(async () => {
      current.dispatchEvent(new WorkbenchEvent('keydown', 'ArrowRight'));
    });
    expect(dom.document.activeElement).toBe(radios()[2]);
    expect(radios().map((element) => element.getAttribute('tabindex'))).toEqual(['-1', '-1', '0']);

    await act(async () => {
      radios()[2].dispatchEvent(new WorkbenchEvent('keydown', 'ArrowRight'));
    });
    expect(dom.document.activeElement).toBe(radios()[2]);
    expect(addButton().tabIndex).toBe(0);
    expect(addButton().getAttribute('role')).toBeNull();
  });

  it('falls back to the selected accent when the focused last custom accent disappears', async () => {
    await act(async () => {
      root.render(makeGrid({
        accents: [...baseAccents, customInfo],
        customAccents: [customAccent],
        selected: 'petit',
      }));
    });
    const customRadio = radios()[3];
    customRadio.focus();
    await act(async () => customRadio.click());
    expect(onSelect).toHaveBeenCalledWith('custom-one');
    expect(radios().map((element) => element.getAttribute('tabindex'))).toEqual(['-1', '-1', '-1', '0']);

    await act(async () => {
      root.render(makeGrid({ selected: 'petit' }));
    });
    expect(radios()).toHaveLength(3);
    expect(radios().map((element) => element.getAttribute('aria-checked'))).toEqual(['false', 'true', 'false']);
    expect(tabStopNames()).toEqual(['Petit']);
  });

  it('falls back to the first accent when the selected custom accent disappears', async () => {
    await act(async () => {
      root.render(makeGrid({
        accents: [...baseAccents, customInfo],
        customAccents: [customAccent],
        selected: 'custom-one',
      }));
    });
    expect(tabStopNames()).toEqual(['Custom One']);

    await act(async () => {
      root.render(makeGrid({ selected: 'custom-one' }));
    });
    expect(radios()).toHaveLength(3);
    expect(tabStopNames()).toEqual(['Quece']);
  });
});

describe('accent preview colours follow the active appearance', () => {
  it('resolves the dark accent and secondary through the same logic as the theme', () => {
    const lightPine = getAccentInfoList('en-US', undefined, 'light')
      .find((accent) => accent.name === 'lukaPine')!;
    const darkPine = getAccentInfoList('en-US', undefined, 'dark')
      .find((accent) => accent.name === 'lukaPine')!;
    expect(lightPine.color).toBe('#0d5740');
    expect(lightPine.secondary).toBe('#2a559d');
    expect(darkPine.color).toBe('#568979');
    expect(darkPine.secondary).toBe('#5074af');

    const resolvedDark = resolveAccentColors(
      {
        name: 'lukaPine',
        label: { 'zh-CN': '松塔星座', 'en-US': 'Pine Constellation' },
        default: '#0d5740',
        hover: '#0b4a36',
        secondary: '#2a559d',
        light: '#dde7e4',
        lightDark: '#020e0a',
        dark: { default: '#568979', hover: '#739e90', secondary: '#5074af' },
      },
      true,
    );
    expect(resolvedDark.default).toBe('#568979');
    expect(resolvedDark.hover).toBe('#739e90');
    expect(resolvedDark.secondary).toBe('#5074af');
    expect(resolvedDark.light).toBe('#020e0a');
  });

  it('applies the same dark accent values as CSS variables', () => {
    const styleProps: Record<string, string> = {};
    const classes = new Set<string>();
    const previousDocument = (globalThis as { document?: unknown }).document;
    const fakeDocument = {
      documentElement: {
        classList: {
          toggle: (className: string, force?: boolean) => {
            if (force) classes.add(className);
            else classes.delete(className);
          },
        },
        style: {
          colorScheme: '',
          setProperty: (name: string, value: string) => {
            styleProps[name] = value;
          },
        },
      },
    };
    (globalThis as unknown as { document: unknown }).document = fakeDocument;
    try {
      applyTheme('dark', 'lukaPine');
      expect(styleProps['--color-accent']).toBe('#568979');
      expect(styleProps['--color-accent-hover']).toBe('#739e90');
      expect(styleProps['--color-accent-secondary']).toBe('#5074af');
      expect(styleProps['--color-cta-bg']).toBe('#093f2e');
      expect(classes.has('dark')).toBe(true);

      applyTheme('light', 'lukaPine');
      expect(styleProps['--color-accent']).toBe('#0d5740');
      expect(styleProps['--color-accent-secondary']).toBe('#2a559d');
      expect(classes.has('dark')).toBe(false);
    } finally {
      (globalThis as unknown as { document: unknown }).document = previousDocument;
    }
  });
});
