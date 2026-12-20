import '@/i18n';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { TaskItem } from '@/components/TaskItem';
import { useAppStore } from '@/stores/appStore';

// Render the current fixture instead of Zustand's empty server snapshot.
vi.mock('@/stores/appStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/stores/appStore')>();
  const store = actual.useAppStore;
  return {
    ...actual,
    useAppStore: Object.assign((select: (state: ReturnType<typeof store.getState>) => unknown) =>
      select(store.getState()), store),
  };
});

describe('completed desktop task selection', () => {
  it.each([
    [true, false, false, 'true'],
    [false, false, false, 'false'],
    [false, true, false, 'mixed'],
    [true, false, true, 'true'],
  ] as const)('enabled=%s once=%s running=%s', (enabled, runOnce, isRunning, checked) => {
    const task = { id: 'a', taskName: 'Cook', enabled, runOnce, optionValues: {}, expanded: false };
    useAppStore.setState({
      projectInterface: {
        interface_version: 2, name: 'Test', controller: [], resource: [],
        task: [{ name: 'Cook', entry: 'Cook' }],
      },
      instances: [{ id: 'flow', name: 'Flow', selectedTasks: [task], isRunning }],
      instanceTaskRunStatus: { flow: { a: 'succeeded' } },
    });
    const html = renderToStaticMarkup(createElement(TaskItem, { task, instanceId: 'flow', desktopMode: true }));
    const checkbox = html.match(/<button[^>]*role="checkbox"[^>]*>/)?.[0];
    expect(checkbox).toContain('aria-checked="' + checked + '"');
    expect(checkbox).toContain('aria-keyshortcuts="Shift+Space"');
    expect(checkbox?.includes('disabled=')).toBe(isRunning);
    expect(html).toContain('text-success');
  });
});
