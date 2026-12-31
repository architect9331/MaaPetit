import i18n from '@/i18n';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { OptionEditor } from '@/components/options/OptionEditor';

const data = vi.hoisted(() => ({ running: false }));
vi.mock('@/stores/appStore', () => ({
  useAppStore: (select: (state: unknown) => unknown) => select({
    projectInterface: {
      controller: [], resource: [],
      option: Object.fromEntries(['CoastalFishing_CastStrategy', 'InlandLakeFishing_CastStrategy', 'Other'].map(
        (key) => [key, { type: 'select', cases: [{ name: 'center_recheck' }, { name: 'predictive_flick' }, { name: 'flick_cast' }, { name: 'adaptive_flick' }, { name: 'independent_reticle' }] }],
      )),
    },
    instances: [{ id: 'other', isRunning: data.running }],
    resolveI18nText: (text: string) => text,
    interfaceTranslations: {},
  }),
}));

function render(optionKey: string, caseName: string, disabled = false) {
  return renderToStaticMarkup(createElement(OptionEditor, {
    optionKey, value: { type: 'select', caseName }, disabled,
  }));
}

function button(html: string, label: string) {
  return html.match(/<button\b[^>]*>/g)?.find(tag => tag.includes(`aria-label="${label}"`));
}

describe.each([
  ['flick_cast', 'optionEditor.resetFlick', 'optionEditor.flickResetBusy'],
  ['independent_reticle', 'optionEditor.resetCastAim', 'optionEditor.castAimResetBusy'],
] as const)('%s calibration reset', (strategy, reset, busy) => {
  it.each(['CoastalFishing_CastStrategy', 'InlandLakeFishing_CastStrategy'])('follows %s selection', (key) => {
    const label = i18n.t(reset);
    expect(button(render(key, 'center_recheck'), label)).toBeUndefined();
    expect(button(render(key, strategy), label)).toBeDefined();
    expect(button(render(key, strategy), label)).not.toContain(' disabled=""');
    expect(button(render(key, strategy, true), label)).toContain(' disabled=""');
    if (strategy === 'flick_cast') {
      expect(button(render(key, 'predictive_flick'), label)).toBeDefined();
      expect(button(render(key, 'adaptive_flick'), i18n.t('optionEditor.resetAdaptiveFlick'))).toBeDefined();
      expect(button(render(key, 'adaptive_flick'), label)).toBeUndefined();
    } else {
      expect(button(render(key, 'flick_cast'), label)).toBeUndefined();
    }
  });

  it('does not render for unrelated options', () => {
    expect(button(render('Other', strategy), i18n.t(reset))).toBeUndefined();
  });

  it('disables reset when a different instance is running', () => {
    data.running = true;
    try {
      const control = button(render('InlandLakeFishing_CastStrategy', strategy), i18n.t(reset));
      expect(control).toContain(' disabled=""');
      expect(control).toContain(i18n.t(busy));
    } finally {
      data.running = false;
    }
  });
});
