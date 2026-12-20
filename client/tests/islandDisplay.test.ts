import { scheduleIslandCollapse } from '@/utils/islandIdle';
import { renderToStaticMarkup } from 'react-dom/server';
import { NumberRoller } from '@/components/fishing/NumberRoller';
import * as React from 'react';
import type { Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IslandTrendChart } from '@/components/fishing/IslandTrendChart';
import type { OverlayHourSlot } from '@/utils/fishingOverlayStats';
import { setLanguage } from '@/i18n';
import { makeWorkbenchDom, WorkbenchEvent, type WorkbenchElement } from './stubs/workbenchDom';

const slots: OverlayHourSlot[] = [
  {
    hour: 8, hourKey: '08', label: '8', rangeLabel: '08:00–09:00',
    catches: 12, activeSecs: 3600, cph: 12, estimatedCph: 11.2, failures: 3, isCurrent: false,
  },
  {
    hour: 9, hourKey: '09', label: '9', rangeLabel: '09:00–10:00',
    catches: 5, activeSecs: 3600, cph: 5, estimatedCph: 6.4, failures: 1, isCurrent: true,
  },
];

let root: Root | undefined;
afterEach(async () => {
  if (root) await React.act(async () => root!.unmount());
  root = undefined;
  vi.unstubAllGlobals();
  setLanguage('en-US');
});

async function mountChart() {
  const dom = makeWorkbenchDom();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('document', dom.document);
  vi.stubGlobal('window', dom.document.defaultView);
  const { createRoot } = await import('react-dom/client');
  const container = dom.document.body.appendChild(dom.document.createElement('div'));
  root = createRoot(container as unknown as HTMLElement);
  await React.act(async () => root!.render(
    React.createElement(IslandTrendChart, { slots, isLight: false, onInteract: vi.fn() }),
  ));
  return container as unknown as WorkbenchElement;
}

describe('IslandTrendChart hover tooltip', () => {
  it.each([
    ['en-US', 'Catches 12 caught', 'Fails 3 times'],
    ['vi-VN', 'Cá câu được 12 con', 'Lần hỏng 3 lần'],
    ['zh-CN', '钓鱼数 12条', '失败数 3次'],
  ] as const)('separates count and unit in %s', async (language, catchesText, failsText) => {
    setLanguage(language);
    const container = await mountChart();
    await React.act(async () => {
      container.elements('rect')[0].dispatchEvent(new WorkbenchEvent('mouseover'));
    });
    const text = container.textContent;
    expect(text).toContain(catchesText);
    expect(text).toContain(failsText);
  });
});

it.each(['1,204.5%', '—'])('exposes the formatted value %s without announcing individual reels', (value) => {
  const html = renderToStaticMarkup(React.createElement(NumberRoller, { value }));
  expect(html).toContain(`aria-label="${value}"`);
  expect(html.match(/aria-hidden="true"/g)).toHaveLength(value.length);
  for (const separator of value.replace(/[0-9]/g, '')) expect(html).toContain('>' + separator + '<');
});

describe('island idle deadline', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('sleeps through pointer traffic and stops after collapsing', () => {
    vi.useFakeTimers();
    const activity = { current: Date.now() };
    const collapse = vi.fn();
    const blocked = vi.fn(() => false);
    scheduleIslandCollapse(15000, activity, blocked, collapse);
    vi.advanceTimersByTime(12000);
    activity.current = Date.now();
    vi.advanceTimersByTime(14999);
    expect(blocked).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(1);
    expect(collapse).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('protects focus and cancels a pending retry on mode changes', () => {
    vi.useFakeTimers();
    const collapse = vi.fn();
    const blocked = vi.fn(() => true);
    const cancel = scheduleIslandCollapse(5000, { current: Date.now() }, blocked, collapse);
    vi.advanceTimersByTime(5000);
    expect(blocked).toHaveBeenCalledOnce();
    cancel();
    vi.advanceTimersByTime(1000);
    expect(collapse).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
