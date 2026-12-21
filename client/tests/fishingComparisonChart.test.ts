import * as React from 'react';
import type { Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FishingComparisonChart } from '@/components/fishing/FishingComparisonChart';
import { setLanguage } from '@/i18n';
import jaJP from '@/i18n/locales/ja-JP';
import zhTW from '@/i18n/locales/zh-TW';
import type { ComparableFishingSession } from '@/utils/fishingComparison';
import { makeWorkbenchDom, WorkbenchEvent, type WorkbenchElement } from './stubs/workbenchDom';

const CJK = /[一-鿿]/;

function session(
  id: string,
  cph: number,
  overrides: Partial<ComparableFishingSession> = {},
): ComparableFishingSession {
  return {
    id,
    sessionId: id,
    dayKey: '2026-12-01',
    mode: 'coastal',
    status: 'completed',
    startedAt: '2026-12-01T08:00:00+08:00',
    startedMs: 0,
    dateShort: '12-01',
    timeShort: '08:00',
    compactLabel: `12-01 08:0${id.slice(-1)}`,
    durationSecs: 1800,
    casts: 20,
    catches: 30,
    escaped: 1,
    timeouts: 1,
    failures: 2,
    cph,
    catchRatePct: 75,
    failRatePct: 10,
    estimatedRevenue: 0,
    revenuePerHour: 0,
    goldCount: 0,
    purpleCount: 0,
    radiantCount: 0,
    appVersion: '0.2.6-beta.8',
    deltaCphPct: null,
    isBestCph: false,
    ...overrides,
  };
}

const sessions = [
  session('s1', 40, { isBestCph: true }),
  session('s2', 30),
  session('s3', 20, { appVersion: null }),
];

function chart(onSelectSessionB = vi.fn()) {
  return React.createElement(FishingComparisonChart, {
    sessions,
    avgCph: 30,
    sessionAId: 's3',
    sessionBId: 's1',
    onSelectSessionB,
    formatSessionOption: (item: ComparableFishingSession) => `${item.compactLabel} · ${item.cph}/h`,
  });
}

let root: Root | undefined;
afterEach(async () => {
  if (root) await React.act(async () => root!.unmount());
  root = undefined;
  vi.unstubAllGlobals();
});

async function mount(element: React.ReactElement) {
  const dom = makeWorkbenchDom();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('document', dom.document);
  vi.stubGlobal('window', dom.document.defaultView);
  const { createRoot } = await import('react-dom/client');
  const container = dom.document.body.appendChild(dom.document.createElement('div'));
  root = createRoot(container as unknown as HTMLElement);
  await React.act(async () => root!.render(element));
  return container as unknown as WorkbenchElement;
}

function styleButton(container: WorkbenchElement, key: 'bar' | 'line') {
  return container.elements('button').find(
    (button) => button.getAttribute('data-chart-style') === key,
  );
}

describe('FishingComparisonChart', () => {
  it('defaults to the line chart with both style buttons present', () => {
    setLanguage('zh-CN');
    const container = renderToStaticMarkup(chart());
    expect(container).toContain('data-compare-chart="line"');
    expect(container).not.toContain('data-compare-chart="bar"');
    const buttons = [...container.matchAll(/<button[^>]*data-chart-style="(bar|line)"[^>]*>/g)];
    const pressed = Object.fromEntries(
      buttons.map((match) => [match[1], /aria-pressed="true"/.test(match[0])]),
    );
    expect(pressed).toEqual({ bar: false, line: true });
    expect(container).toContain('柱状图');
    expect(container).toContain('折线图');
  });

  it('switches between line and bar via the segmented buttons', async () => {
    setLanguage('zh-CN');
    const container = await mount(chart());
    const chartMode = () =>
      container.elements('div').find((el) => el.getAttribute('data-compare-chart') !== null)
        ?.getAttribute('data-compare-chart');
    expect(chartMode()).toBe('line');
    expect(styleButton(container, 'line')?.getAttribute('aria-pressed')).toBe('true');
    expect(styleButton(container, 'bar')?.getAttribute('aria-pressed')).toBe('false');

    await React.act(async () => styleButton(container, 'bar')!.click());
    expect(chartMode()).toBe('bar');
    expect(styleButton(container, 'bar')?.getAttribute('aria-pressed')).toBe('true');
    expect(styleButton(container, 'line')?.getAttribute('aria-pressed')).toBe('false');

    await React.act(async () => styleButton(container, 'line')!.click());
    expect(chartMode()).toBe('line');
    expect(styleButton(container, 'line')?.getAttribute('aria-pressed')).toBe('true');
  });

  it.each(['bar', 'line'] as const)(
    'selects session B from a %s chart data point (A is ignored)',
    async (style) => {
      setLanguage('zh-CN');
      const onSelectSessionB = vi.fn();
      const container = await mount(chart(onSelectSessionB));
      if (style === 'bar') {
        await React.act(async () => styleButton(container, 'bar')!.click());
      }
      const targets = container.elements('button').filter(
        (button) => button.getAttribute('data-comparison-session') !== null,
      );
      expect(targets).toHaveLength(3);
      await React.act(async () => targets[1].click());
      expect(onSelectSessionB).toHaveBeenCalledWith('s2');
      // The baseline session A (s3) is never selected as B.
      await React.act(async () => targets[2].click());
      expect(onSelectSessionB).toHaveBeenCalledTimes(1);
      await React.act(async () => targets[0].click());
      expect(onSelectSessionB).toHaveBeenCalledWith('s1');
    },
  );

  it.each(['en-US', 'vi-VN', 'ko-KR'])(
    'renders the style controls in %s without falling back to Chinese',
    (language) => {
      setLanguage(language);
      const markup = renderToStaticMarkup(chart());
      expect(markup).not.toMatch(CJK);
    },
  );

  it.each(['zh-TW', 'ja-JP'])(
    'localizes the style controls in %s',
    (language) => {
      setLanguage(language);
      const chartStrings =
        (language === 'zh-TW' ? zhTW : jaJP).stats.fishing.dashboard.chart;
      const markup = renderToStaticMarkup(chart());
      expect(markup).toContain(`aria-label="${chartStrings.styleLabel}"`);
      expect(markup).toContain(`data-mp-tooltip="${chartStrings.styleBar}"`);
      expect(markup).toContain(`data-mp-tooltip="${chartStrings.styleLine}"`);
    },
  );

  it('updates the focused session readout on hover', async () => {
    setLanguage('en-US');
    const container = await mount(chart());
    const targets = container.elements('button').filter(
      (button) => button.getAttribute('data-comparison-session') !== null,
    );
    expect(container.elements('div').find((el) => el.getAttribute('data-compare-readout') === 'true')
      ?.getAttribute('data-session-id')).toBe('s1');
    await React.act(async () => targets[1].dispatchEvent(new WorkbenchEvent('mouseover')));
    const readout = container.elements('div').find(
      (el) => el.getAttribute('data-compare-readout') === 'true',
    );
    expect(readout?.getAttribute('data-session-id')).toBe('s2');
    expect(container.textContent).toContain('12-01 08:02');
    expect(container.textContent).toContain('30.0/h');
  });

  it('always keeps the A/B axis labels visible with many sessions', async () => {
    setLanguage('zh-CN');
    const many = Array.from({ length: 12 }, (_, index) =>
      session(`s${index + 1}`, 10 + index, { dateShort: `12-${String(index + 1).padStart(2, '0')}` }),
    );
    const container = renderToStaticMarkup(
      React.createElement(FishingComparisonChart, {
        sessions: many,
        avgCph: 15,
        sessionAId: 's12',
        sessionBId: 's11',
        onSelectSessionB: vi.fn(),
        formatSessionOption: (item: ComparableFishingSession) => item.compactLabel,
      }),
    );
    const labels = [...container.matchAll(/<span[^>]*>(A|B)<\/span>/g)].map((match) => match[1]);
    expect(labels).toContain('A');
    expect(labels).toContain('B');
  });

  it('restores the original bar chart axis labels (all dates and versions)', async () => {
    setLanguage('zh-CN');
    const container = await mount(chart());
    await React.act(async () => styleButton(container, 'bar')!.click());
    const markup = container.textContent;
    expect(markup).toContain('12-01');
    expect(markup).toContain('v0.2.6-beta.8');
  });
});
