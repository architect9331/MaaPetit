import * as React from 'react';
import type { Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '@/i18n';
import {
  FishingReportPanel,
  type FishingStatsResponse,
} from '@/components/FishingReportPanel';
import {
  estimateFishingProfit,
  DEFAULT_FISHING_PROFIT_SETTINGS,
} from '@/utils/fishingProfit';
import type { SelectDropdownProps } from '@/components/ui/SelectDropdown';
import { makeWorkbenchDom, type WorkbenchElement } from './stubs/workbenchDom';
import enUS from '@/i18n/locales/en-US';
import jaJP from '@/i18n/locales/ja-JP';
import koKR from '@/i18n/locales/ko-KR';
import viVN from '@/i18n/locales/vi-VN';
import zhCN from '@/i18n/locales/zh-CN';
import zhTW from '@/i18n/locales/zh-TW';
import {
  collapseSessions,
  orderSessionsNewestFirst,
} from '@/utils/fishingSessionList';
import type { SupportedLanguage } from '@/i18n';

// The real dropdown portals its menu to document.body, which the lightweight
// test DOM does not support; render options as buttons so filters can be driven.
vi.mock('@/components/ui/SelectDropdown', () => ({
  SelectDropdown: (props: SelectDropdownProps) => React.createElement(
    'div',
    { 'data-fish-filter': props.value },
    props.options.map((option) => React.createElement(
      'button',
      { key: option.value, onClick: () => props.onChange(option.value) },
      option.label,
    )),
  ),
}));

const DAY = '2026-12-01';
const OTHER_DAY = '2026-12-02';
const FISH = { 红纹刺鳅: 5 };

function session(id: string, startedAt: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    session_id: id,
    mode: 'coastal',
    status: 'completed',
    started_at: startedAt,
    ended_at: startedAt,
    duration_secs: 60,
    casts: 2,
    catches: 1,
    gold_catches: 0,
    new_catches: 0,
    unidentified_catches: 0,
    eats: 0,
    escaped: 0,
    timeouts: 0,
    fish: { 红纹刺鳅: 1 },
    ...extra,
  };
}

function makeData(overrides: {
  sessions?: ReturnType<typeof session>[];
  otherSessions?: ReturnType<typeof session>[];
  fish?: Record<string, number>;
} = {}): FishingStatsResponse {
  const sessions = overrides.sessions ?? [
    session('s1', `${DAY}T08:00:00`),
    session('s2', `${DAY}T09:00:00`),
    session('s3', `${DAY}T10:00:00`),
    session('s4', `${DAY}T11:00:00`),
    session('s5', `${DAY}T12:00:00`),
  ];
  return {
    selected_key: 'uid-1',
    accounts: [],
    stats: {
      schema_version: 1,
      scope: 'account',
      account_key: 'uid-1',
      days: {
        [DAY]: { fish: overrides.fish ?? FISH, sessions },
        [OTHER_DAY]: {
          fish: { 红纹刺鳅: 1 },
          sessions: overrides.otherSessions ?? [session('o1', `${OTHER_DAY}T08:00:00`)],
        },
      },
    },
  };
}

function panelProps(data: FishingStatsResponse | null, day = DAY) {
  return {
    data,
    expectedAccountKey: 'uid-1',
    loading: false,
    error: '',
    clearing: false,
    monthKey: '2026-12',
    selectedDay: day,
    onRefresh: vi.fn(),
    onClear: vi.fn(),
  };
}

let root: Root | undefined;

beforeEach(() => setLanguage('zh-CN'));

afterEach(async () => {
  if (root) await React.act(async () => root!.unmount());
  root = undefined;
  vi.unstubAllGlobals();
});

async function mount(element: React.ReactElement): Promise<WorkbenchElement> {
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

function sessionIds(container: WorkbenchElement): string[] {
  return container
    .elements('div')
    .map((el) => el.getAttribute('data-fishing-session-id'))
    .filter((id): id is string => Boolean(id));
}

/** The collapse/expand toggle, found by its copy so other aria-expanded buttons don't match. */
function collapseButton(container: WorkbenchElement): WorkbenchElement | undefined {
  return container
    .elements('button')
    .find((button) => button.textContent.includes('展开其余') || button.textContent.includes('收起记录'));
}

function buttonByText(container: WorkbenchElement, text: string): WorkbenchElement | undefined {
  return container.elements('button').find((button) => button.textContent === text);
}

describe('fishing detail session list collapse', () => {
  it('renders only the newest 3 sessions by default and keeps the total count', async () => {
    const container = await mount(React.createElement(FishingReportPanel, panelProps(makeData())));
    // filteredSessions reverses the ledger, so s5..s1 is newest-first: newest 3 are s5, s4, s3.
    expect(sessionIds(container)).toEqual(['s5', 's4', 's3']);
    expect(container.textContent).toContain('5 场');
    expect(container.textContent).toContain('展开其余 2 场');

    const toggle = collapseButton(container);
    expect(toggle?.getAttribute('aria-expanded')).toBe('false');
    // Reuses the species-ranking bottom toggle: full-width rounded bordered button.
    expect(toggle?.getAttribute('class')).toContain('w-full');
    expect(toggle?.getAttribute('class')).toContain('rounded-xl');
    expect(toggle?.getAttribute('class')).toContain('border');
    expect(toggle?.getAttribute('class')).toContain('justify-center');
    // Chevron icon is rendered inside the button.
    expect(toggle?.elements('svg').length).toBe(1);
  });

  it('shows no toggle when there are exactly 3 sessions', async () => {
    const data = makeData({
      sessions: [
        session('s1', `${DAY}T08:00:00`),
        session('s2', `${DAY}T09:00:00`),
        session('s3', `${DAY}T10:00:00`),
      ],
    });
    const container = await mount(React.createElement(FishingReportPanel, panelProps(data)));
    expect(sessionIds(container)).toEqual(['s3', 's2', 's1']);
    expect(collapseButton(container)).toBeUndefined();
    expect(container.textContent).not.toContain('展开其余');
    expect(container.textContent).not.toContain('收起记录');
  });

  it('shows no toggle when fewer than 3 sessions match', async () => {
    const data = makeData({ sessions: [session('s1', `${DAY}T08:00:00`)] });
    const container = await mount(React.createElement(FishingReportPanel, panelProps(data)));
    expect(sessionIds(container)).toEqual(['s1']);
    expect(collapseButton(container)).toBeUndefined();
  });

  it('expands all sessions and collapses back, with the toggle at the list bottom', async () => {
    const container = await mount(React.createElement(FishingReportPanel, panelProps(makeData())));
    let toggle = collapseButton(container)!;
    expect(toggle.textContent).toContain('展开其余 2 场');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');

    await React.act(async () => toggle.click());
    expect(sessionIds(container)).toEqual(['s5', 's4', 's3', 's2', 's1']);
    toggle = collapseButton(container)!;
    expect(toggle.textContent).toContain('收起记录');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    // The toggle must follow the last session card, not replace it or sit above it.
    const allElements = container.elements();
    const lastSessionIndex = allElements.findIndex((el) => el.getAttribute('data-fishing-session-id') === 's1');
    expect(allElements.indexOf(toggle)).toBeGreaterThan(lastSessionIndex);

    await React.act(async () => toggle.click());
    expect(sessionIds(container)).toEqual(['s5', 's4', 's3']);
    expect(collapseButton(container)!.getAttribute('aria-expanded')).toBe('false');
  });

  it('sorts by started_at descending when the incoming order is not newest-first', () => {
    const data = makeData({
      sessions: [
        session('oldest', `${DAY}T08:00:00`),
        session('newest', `${DAY}T12:00:00`),
        session('middle', `${DAY}T10:00:00`),
        session('second', `${DAY}T11:00:00`),
      ],
    });
    // filteredSessions reverses the array, giving second..oldest, which is not time-descending.
    const html = renderToStaticMarkup(React.createElement(FishingReportPanel, panelProps(data)));
    const ids = [...html.matchAll(/data-fishing-session-id="([^"]+)"/g)].map((m) => m[1]);
    expect(ids).toEqual(['newest', 'second', 'middle']);
    expect(html).toContain('展开其余 1 场');
  });

  it('resets to collapsed when the mode filter changes', async () => {
    const data = makeData({
      sessions: [
        session('c1', `${DAY}T08:00:00`, { mode: 'coastal' }),
        session('c2', `${DAY}T09:00:00`, { mode: 'coastal' }),
        session('a1', `${DAY}T10:00:00`, { mode: 'assist' }),
        session('a2', `${DAY}T11:00:00`, { mode: 'assist' }),
        session('c3', `${DAY}T12:00:00`, { mode: 'coastal' }),
      ],
    });
    const container = await mount(React.createElement(FishingReportPanel, panelProps(data)));
    await React.act(async () => collapseButton(container)!.click());
    expect(sessionIds(container)).toEqual(['c3', 'a2', 'a1', 'c2', 'c1']);

    await React.act(async () => buttonByText(container, '常驻提竿')!.click());
    expect(sessionIds(container)).toEqual(['a2', 'a1']);
    expect(collapseButton(container)).toBeUndefined();

    // Switching back to all modes must stay collapsed too.
    await React.act(async () => buttonByText(container, '全部')!.click());
    expect(sessionIds(container)).toEqual(['c3', 'a2', 'a1']);
    expect(container.textContent).toContain('展开其余 2 场');
    expect(collapseButton(container)!.getAttribute('aria-expanded')).toBe('false');
  });

  it('resets to collapsed when the species filter changes', async () => {
    const data = makeData({
      sessions: [
        session('f1', `${DAY}T08:00:00`, { fish: { 红纹刺鳅: 1 } }),
        session('f2', `${DAY}T09:00:00`, { fish: { 红纹刺鳅: 1 } }),
        session('f3', `${DAY}T10:00:00`, { fish: { 红纹刺鳅: 1 } }),
        session('f4', `${DAY}T11:00:00`, { fish: { 红纹刺鳅: 1 } }),
        session('g1', `${DAY}T12:00:00`, { fish: { 鳕鱼: 1 } }),
      ],
      fish: { 红纹刺鳅: 4, 鳕鱼: 1 },
    });
    const container = await mount(React.createElement(FishingReportPanel, panelProps(data)));
    await React.act(async () => collapseButton(container)!.click());
    expect(sessionIds(container)).toHaveLength(5);

    const speciesOption = () =>
      container.elements('button').find((button) => button.textContent.includes('鳕鱼'))!;
    await React.act(async () => speciesOption().click());
    expect(sessionIds(container)).toEqual(['g1']);
    expect(collapseButton(container)).toBeUndefined();

    await React.act(async () =>
      container.elements('button').find((button) => button.textContent.includes('全部鱼种'))!.click(),
    );
    expect(sessionIds(container)).toEqual(['g1', 'f4', 'f3']);
    expect(container.textContent).toContain('展开其余 2 场');
    expect(collapseButton(container)!.getAttribute('aria-expanded')).toBe('false');
  });

  it('resets to collapsed when the selected day changes', async () => {
    const data = makeData({
      otherSessions: [
        session('o1', `${OTHER_DAY}T08:00:00`),
        session('o2', `${OTHER_DAY}T09:00:00`),
        session('o3', `${OTHER_DAY}T10:00:00`),
        session('o4', `${OTHER_DAY}T11:00:00`),
      ],
    });
    const container = await mount(React.createElement(FishingReportPanel, panelProps(data)));
    await React.act(async () => collapseButton(container)!.click());
    expect(sessionIds(container)).toHaveLength(5);

    await React.act(async () => root!.render(React.createElement(FishingReportPanel, panelProps(data, OTHER_DAY))));
    expect(sessionIds(container)).toEqual(['o4', 'o3', 'o2']);
    expect(container.textContent).toContain('展开其余 1 场');
    expect(collapseButton(container)!.getAttribute('aria-expanded')).toBe('false');
  });

  it('does not persist the expanded state to localStorage', async () => {
    const dom = makeWorkbenchDom();
    const store: Record<string, string> = {};
    const storage = {
      getItem: (key: string) => store[key] ?? null,
      setItem: (key: string, value: string) => { store[key] = value; },
      removeItem: (key: string) => { delete store[key]; },
    };
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('document', dom.document);
    vi.stubGlobal('window', Object.assign(dom.document.defaultView, { localStorage: storage }));
    vi.stubGlobal('localStorage', storage);
    const { createRoot } = await import('react-dom/client');
    const container = dom.document.body.appendChild(dom.document.createElement('div'));
    root = createRoot(container as unknown as HTMLElement);
    await React.act(async () => root!.render(React.createElement(FishingReportPanel, panelProps(makeData()))));
    const beforeExpand = { ...store };
    await React.act(async () => collapseButton(container as unknown as WorkbenchElement)!.click());
    expect(sessionIds(container as unknown as WorkbenchElement)).toHaveLength(5);
    // Hydrated state unchanged: the expanded flag lives only in component memory.
    expect(store).toEqual(beforeExpand);
    const reloaded = renderToStaticMarkup(React.createElement(FishingReportPanel, panelProps(makeData())));
    expect([...reloaded.matchAll(/data-fishing-session-id="/g)]).toHaveLength(3);
  });

  it('keeps filtered profit based on every filtered session, not the collapsed 3', async () => {
    const sessions = [
      session('s1', `${DAY}T08:00:00`, { fish: { 虹鳟: 1 } }),
      session('s2', `${DAY}T09:00:00`, { fish: { 虹鳟: 1 } }),
      session('s3', `${DAY}T10:00:00`, { fish: { 虹鳟: 1 } }),
      session('s4', `${DAY}T11:00:00`, { fish: { 虹鳟: 1 } }),
      session('s5', `${DAY}T12:00:00`, { fish: { 虹鳟: 1 } }),
    ];
    const container = await mount(
      React.createElement(FishingReportPanel, panelProps(makeData({ sessions, fish: { 虹鳟: 5 } }))),
    );
    // Pick a species filter so the day estimate aggregates filteredSessions (not selectedDoc.fish).
    await React.act(async () =>
      container.elements('button').find((button) => button.textContent.includes('虹鳟'))!.click(),
    );
    expect(sessionIds(container)).toEqual(['s5', 's4', 's3']);
    expect(container.textContent).toContain('5 场');
    // The collapsed list renders 3 cards, while the filtered day estimate still prices all 5.
    const expected = estimateFishingProfit(
      { fish: { 虹鳟: 5 }, durationSecs: 0 },
      DEFAULT_FISHING_PROFIT_SETTINGS,
    );
    expect(expected.pricedCount).toBe(5);
    expect(container.textContent).toContain(`${Math.round(expected.directWeighted).toLocaleString('zh-CN')}`);
    expect(container.textContent).toContain('共 5 条');
  });

  it('collapses only the rendered list; counts and session data stay complete', () => {
    const sessions = [
      session('s1', `${DAY}T08:00:00`),
      session('s2', `${DAY}T09:00:00`),
      session('s3', `${DAY}T10:00:00`),
      session('s4', `${DAY}T11:00:00`),
      session('s5', `${DAY}T12:00:00`),
    ];
    const collapsed = collapseSessions(sessions, false);
    expect(collapsed.visible.map((item) => item.id)).toEqual(['s5', 's4', 's3']);
    expect(collapsed).toMatchObject({ hasMore: true, hiddenCount: 2 });
    const expanded = collapseSessions(sessions, true);
    expect(expanded.visible.map((item) => item.id)).toEqual(['s5', 's4', 's3', 's2', 's1']);
    expect(expanded).toMatchObject({ hasMore: true, hiddenCount: 2 });
    expect(collapseSessions(sessions.slice(0, 3), false)).toMatchObject({ hasMore: false, hiddenCount: 0 });
  });

  it('keeps started_at ordering stable, including missing or invalid timestamps', () => {
    const ordered = orderSessionsNewestFirst([
      { id: 'middle', started_at: `${DAY}T10:00:00` },
      { id: 'tie-a', started_at: `${DAY}T10:00:00` },
      { id: 'newest', started_at: `${DAY}T12:00:00` },
      { id: 'missing', started_at: null },
      { id: 'oldest', started_at: `${DAY}T08:00:00` },
    ]);
    expect(ordered.map((item) => item.id)).toEqual(['newest', 'middle', 'tie-a', 'oldest', 'missing']);

    // Two sessions without started_at must keep a deterministic (stable) order.
    const bothMissing = orderSessionsNewestFirst([
      { id: 'missing-a', started_at: null },
      { id: 'newest', started_at: `${DAY}T12:00:00` },
      { id: 'missing-b', started_at: undefined },
    ]);
    expect(bothMissing.map((item) => item.id)).toEqual(['newest', 'missing-a', 'missing-b']);

    const alreadyNewestFirst = [
      { id: 'newest', started_at: `${DAY}T12:00:00` },
      { id: 'older', started_at: `${DAY}T08:00:00` },
    ];
    const result = orderSessionsNewestFirst(alreadyNewestFirst);
    expect(result.map((item) => item.id)).toEqual(['newest', 'older']);
    expect(alreadyNewestFirst[0].id).toBe('newest');
  });

  it('resets to collapsed when the selected account changes', async () => {
    const data = makeData({
      sessions: [
        session('a1', `${DAY}T08:00:00`),
        session('a2', `${DAY}T09:00:00`),
        session('a3', `${DAY}T10:00:00`),
        session('a4', `${DAY}T11:00:00`),
      ],
    });
    const container = await mount(React.createElement(FishingReportPanel, panelProps(data)));
    await React.act(async () => collapseButton(container)!.click());
    expect(sessionIds(container)).toEqual(['a4', 'a3', 'a2', 'a1']);

    const otherAccount = { ...data, selected_key: 'uid-2' };
    await React.act(async () => root!.render(React.createElement(FishingReportPanel, panelProps(otherAccount))));
    expect(sessionIds(container)).toEqual(['a4', 'a3', 'a2']);
    expect(collapseButton(container)!.getAttribute('aria-expanded')).toBe('false');
  });

  it('resets to collapsed when the detail habitat filter changes', async () => {
    const fish = { 鳇鱼: 5, 红纹刺鳅: 1 };
    const sessions = [
      session('s1', `${DAY}T08:00:00`, { fish: { 鳇鱼: 1 } }),
      session('s2', `${DAY}T09:00:00`, { fish: { 鳇鱼: 1 } }),
      session('s3', `${DAY}T10:00:00`, { fish: { 鳇鱼: 1 } }),
      session('s4', `${DAY}T11:00:00`, { fish: { 鳇鱼: 1 } }),
      session('s5', `${DAY}T12:00:00`, { fish: { 红纹刺鳅: 1 } }),
    ];
    const container = await mount(
      React.createElement(FishingReportPanel, panelProps(makeData({ sessions, fish }))),
    );
    await React.act(async () => collapseButton(container)!.click());
    expect(sessionIds(container)).toHaveLength(5);

    const detailLowlake = container
      .elements('button')
      .find((button) => button.getAttribute('data-habitat-option') === 'lowlake')!;
    await React.act(async () => detailLowlake.click());
    // The habitat filter narrows the stream; the collapse state must not survive the change.
    expect(sessionIds(container).length).toBeLessThan(5);
    expect(sessionIds(container).length).toBeLessThanOrEqual(3);
    const toggle = collapseButton(container);
    if (toggle) expect(toggle.getAttribute('aria-expanded')).toBe('false');
  });

  it('renders the en-US expand count for a single remaining session', () => {
    setLanguage('en-US');
    const data = makeData({
      sessions: [
        session('s1', `${DAY}T08:00:00`),
        session('s2', `${DAY}T09:00:00`),
        session('s3', `${DAY}T10:00:00`),
        session('s4', `${DAY}T11:00:00`),
      ],
    });
    const html = renderToStaticMarkup(React.createElement(FishingReportPanel, panelProps(data)));
    expect(html).toContain('Show 1 more session(s)');
    setLanguage('zh-CN');
  });
});

describe('fishing detail collapse copy in every locale', () => {
  const locales = { 'zh-CN': zhCN, 'zh-TW': zhTW, 'en-US': enUS, 'ja-JP': jaJP, 'ko-KR': koKR, 'vi-VN': viVN };

  it.each(Object.entries(locales))('%s has both session collapse keys with the count placeholder', (_language, locale) => {
    const sessions = (locale as unknown as { stats: { fishing: { panel: { sessions: Record<string, string> } } } })
      .stats.fishing.panel.sessions;
    expect(sessions.expandMore).toBeTruthy();
    expect(sessions.expandMore).toContain('{{n}}');
    expect(sessions.collapse).toBeTruthy();
    expect(sessions.collapse).not.toContain('{{');
  });

  it('renders the expand copy in each language', () => {
    const expectations: Record<SupportedLanguage, string> = {
      'zh-CN': '展开其余 2 场',
      'zh-TW': '展開其餘 2 場',
      'en-US': 'Show 2 more session(s)',
      'ja-JP': '残り 2 回を表示',
      'ko-KR': '나머지 2회 펼치기',
      'vi-VN': 'Xem thêm 2 lượt',
    };
    for (const [language, expand] of Object.entries(expectations) as Array<[SupportedLanguage, string]>) {
      setLanguage(language);
      const html = renderToStaticMarkup(React.createElement(FishingReportPanel, panelProps(makeData())));
      expect(html).toContain(expand);
    }
    setLanguage('zh-CN');
  });
});
