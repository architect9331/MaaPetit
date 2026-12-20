import '@/i18n';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { TaskItem } from '@/components/TaskItem';
import { FlowQuickPickMenu } from '@/components/shell/DesktopMainWorkspace';
import { TabRail } from '@/components/ui/TabRail';
import { TabBar } from '@/components/TabBar';
import { useAppStore } from '@/stores/appStore';

// Render the current fixture instead of Zustand's empty server snapshot.
vi.mock('@/stores/appStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/stores/appStore')>();
  const store = actual.useAppStore;
  return {
    ...actual,
    useAppStore: Object.assign(
      (select?: (state: ReturnType<typeof store.getState>) => unknown) =>
        select ? select(store.getState()) : store.getState(),
      store,
    ),
  };
});

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

function setupTaskFixture(status: 'idle' | 'pending' | 'running' | 'succeeded' | 'failed', isRunning = true) {
  const task = {
    id: 'task-1',
    taskName: 'Cook',
    enabled: true,
    runOnce: false,
    optionValues: {},
    expanded: false,
  };
  useAppStore.setState({
    projectInterface: {
      interface_version: 2,
      name: 'Test',
      controller: [],
      resource: [],
      task: [{ name: 'Cook', entry: 'Cook' }],
    },
    instances: [{ id: 'flow-1', name: '日常自动流', selectedTasks: [task], isRunning }],
    instanceTaskRunStatus: { 'flow-1': { 'task-1': status } },
  });
  return task;
}

describe('TaskItem running-state indicators', () => {
  it('renders breathing indicator and highlight for running desktop task without verbose right-side status text', () => {
    const task = setupTaskFixture('running', true);
    const html = renderToStaticMarkup(createElement(TaskItem, { task, instanceId: 'flow-1', desktopMode: true }));

    expect(html).toContain('task-running-indicator');
    expect(html).toContain('bg-[var(--mp-accent-soft)]/45');
    expect(html).not.toMatch(/role="checkbox"/);
    expect(html).not.toContain('inline-flex items-center text-error');
    expect(html).not.toContain('text-success');
    // Verbose visible status text stays removed; sr-only live status stays present.
    expect(html).toMatch(/<span role="status" class="sr-only">[^<]+<\/span>/);
  });

  it('renders compact error icon and keeps checkbox for failed desktop task', () => {
    const task = setupTaskFixture('failed', true);
    const html = renderToStaticMarkup(createElement(TaskItem, { task, instanceId: 'flow-1', desktopMode: true }));

    expect(html).toMatch(/role="checkbox"/);
    expect(html).toContain('inline-flex items-center text-error');
    expect(html).not.toContain('task-running-indicator');
    expect(html).not.toContain('text-success');
  });

  it('renders compact success icon and keeps interactive checkbox for succeeded desktop task', () => {
    const task = setupTaskFixture('succeeded', false);
    const html = renderToStaticMarkup(createElement(TaskItem, { task, instanceId: 'flow-1', desktopMode: true }));

    const checkbox = html.match(/<button[^>]*role="checkbox"[^>]*>/)?.[0];
    expect(checkbox).toBeDefined();
    expect(checkbox?.includes('disabled=')).toBe(false);
    expect(html).toContain('text-success');
    expect(html).not.toContain('inline-flex items-center text-error');
    expect(html).not.toContain('task-running-indicator');
  });

  it('keeps pending desktop task neutral without running/error/success icons', () => {
    const task = setupTaskFixture('pending', true);
    const html = renderToStaticMarkup(createElement(TaskItem, { task, instanceId: 'flow-1', desktopMode: true }));

    expect(html).toMatch(/role="checkbox"/);
    expect(html).not.toContain('task-running-indicator');
    expect(html).not.toContain('inline-flex items-center text-error');
    expect(html).not.toContain('text-success');
  });

  it('restores left status bar and task-item-running class in non-desktop card mode', () => {
    const task = setupTaskFixture('running', true);
    const html = renderToStaticMarkup(createElement(TaskItem, { task, instanceId: 'flow-1', desktopMode: false }));

    expect(html).toContain('task-item-running');
    expect(html).toContain('w-1.5 transition-colors bg-accent task-running-indicator');
  });
});

describe('flow switcher running indicators', () => {
  it('renders running dot only for running items in FlowQuickPickMenu', () => {
    const html = renderToStaticMarkup(
      createElement(FlowQuickPickMenu, {
        instances: [
          { id: 'f1', name: '日常自动流', isRunning: true },
          { id: 'f2', name: '副号日常', isRunning: false },
        ],
        activeInstanceId: 'f2',
        closingTabIds: [],
        closeLabel: '关闭',
        onSelect: () => {},
        onCloseInstance: () => {},
      }),
    );

    const dots = html.match(/task-running-indicator/g) ?? [];
    expect(dots).toHaveLength(1);
  });

  it('renders running dot only for running items in TabRail', () => {
    const html = renderToStaticMarkup(
      createElement(TabRail, {
        mode: 'editable',
        editable: {},
        items: [
          { id: 'f1', content: '日常自动流', isRunning: true },
          { id: 'f2', content: '副号日常', isRunning: false },
        ],
        activeId: 'f2',
        onSelect: () => {},
        ariaLabel: 'flows',
      }),
    );

    const dots = html.match(/task-running-indicator/g) ?? [];
    expect(dots).toHaveLength(1);
  });

  it('renders running dot only for running instances in TabBar', () => {
    useAppStore.setState({
      instances: [
        { id: 'f1', name: '日常自动流', selectedTasks: [], isRunning: true },
        { id: 'f2', name: '副号日常', selectedTasks: [], isRunning: false },
      ],
      activeInstanceId: 'f2',
    });

    const html = renderToStaticMarkup(createElement(TabBar));
    const dots = html.match(/task-running-indicator/g) ?? [];
    expect(dots).toHaveLength(1);
  });
});

describe('sidebar dot and mid-width topbar contracts', () => {
  it('uses mp-nav-fade-dot and puts tooltip on #sidebar-autoflow-entry instead of the 6px dot', () => {
    const sidebar = read('../src/components/shell/DesktopSidebar.tsx');
    expect(sidebar).not.toContain('mp-nav-fade-badge');
    expect(sidebar).toContain('mp-nav-fade mp-nav-fade-dot');
    const dotMatch = sidebar.match(/<span\s+className="mp-nav-fade mp-nav-fade-dot[^"]*"[^>]*\/>/s)?.[0];
    expect(dotMatch).toBeDefined();
    expect(dotMatch).not.toContain('data-mp-tooltip');
    expect(sidebar).toMatch(/id="sidebar-autoflow-entry"[\s\S]*?data-mp-tooltip=/);
  });

  it('keeps desktop topbar progress visible below 1280px with compact layout', () => {
    const workspace = read('../src/components/shell/DesktopMainWorkspace.tsx');
    expect(workspace).not.toMatch(/context=\{\s*!isMobile && isRunning && runProgress \?\s*\(\s*<div className="hidden xl:inline-flex/);
    expect(workspace).toContain('hidden xl:inline font-semibold text-accent');
  });
});
