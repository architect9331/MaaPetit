import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeWorkbenchDom } from './stubs/workbenchDom';
import { useHandbookMarks } from '../src/records/marks/useHandbookMarks';
import { freshMarks, readMarked } from './stubs/marks';
import { marksHost } from './stubs/marksHost';

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  dismiss: vi.fn(),
  isOpen: true,
  t: (key: string, options?: { name?: string; defaultValue?: string }) => {
    if (key === 'common.undo') return '撤销';
    if (key === 'common.workbenchProgressChangedItem') {
      return options?.defaultValue ?? `Updated ${options?.name ?? ''}`;
    }
    return options?.defaultValue ?? key;
  },
}));

vi.mock('sonner', () => ({ toast: Object.assign(mocks.toast, { dismiss: mocks.dismiss }) }));
vi.mock('@/utils/hostClient', async (original) => (await import('./stubs/marksHost')).withMarks(await original<object>()));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: mocks.t }) }));

describe('useHandbookMarks manual toggle undo', () => {
  beforeEach(() => {
    mocks.toast.mockReset();
    mocks.dismiss.mockReset();
    freshMarks();
  });

  async function mount(initialOwned: string[] = [], open = true, getLabel?: (id: string) => string | undefined) {
    await readMarked(['progress', initialOwned]);
    mocks.isOpen = open;
    const dom = makeWorkbenchDom();
    vi.stubGlobal('React', React);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('document', dom.document);
    vi.stubGlobal('window', dom.document.defaultView);
    let current: ReturnType<typeof useHandbookMarks> | undefined;
    function Harness() {
      current = useHandbookMarks({ id: 'progress', ids: new Set(['first', 'second']) }, mocks.isOpen, getLabel);
      return null;
    }
    const container = document.body.appendChild(document.createElement('div'));
    const { createRoot } = await import('react-dom/client');
    const root = createRoot(container);
    await React.act(async () => root.render(React.createElement(Harness)));
    return {
      get result() { return current!; },
      async run(fn: () => void) { await React.act(async () => fn()); },
      async setOpen(value: boolean) {
        mocks.isOpen = value;
        await React.act(async () => root.render(React.createElement(Harness)));
      },
      async unmount() {
        await React.act(async () => root.unmount());
        container.parentNode?.removeChild(container);
      },
    };
  }

  it('restores a manually toggled item without replacing later progress', async () => {
    const hook = await mount();
    await hook.run(() => hook.result.toggle('first', '第一项'));
    expect(hook.result.marked!.has('first')).toBe(true);
    expect(mocks.toast).toHaveBeenCalledTimes(1);
    expect(mocks.toast.mock.calls[0][0]).toContain('第一项');

    const options = mocks.toast.mock.calls[0][1] as { action: { onClick: () => void } };
    await hook.run(() => hook.result.toggle('second', '第二项'));
    await hook.run(() => options.action.onClick());

    expect(hook.result.marked!.has('first')).toBe(false);
    expect(hook.result.marked!.has('second')).toBe(true);
    await hook.unmount();
  });

  it('says nothing of a tick that was not saved: it is not there any more, and the page says why', async () => {
    const hook = await mount();
    marksHost.unwritable = 'disk full';
    await hook.run(() => hook.result.toggle('first', '第一项'));
    expect([hook.result.marked!.has('first'), hook.result.notice?.tone]).toEqual([false, 'warning']);
    expect(mocks.toast).not.toHaveBeenCalled();
    marksHost.unwritable = null;
    await hook.run(() => hook.result.toggle('first', '第一项'));
    expect(mocks.toast).toHaveBeenCalledTimes(1);
    await hook.unmount();
  });

  it('undoes removing an item that was already marked', async () => {
    const hook = await mount(['first']);
    await hook.run(() => hook.result.toggle('first', '第一项'));
    expect(hook.result.marked!.has('first')).toBe(false);

    const options = mocks.toast.mock.calls[0][1] as { action: { onClick: () => void } };
    await hook.run(() => options.action.onClick());
    expect(hook.result.marked!.has('first')).toBe(true);
    await hook.unmount();
  });

  it('undoes it for the account it was made for, though the page shows another one by then', async () => {
    const OTHER = 'CN:500000002';
    marksHost.mark('progress', ['second'], { account: OTHER });
    const hook = await mount(['first']);
    await hook.run(() => hook.result.toggle('second'));
    await React.act(async () => marksHost.elsewhere(() => { marksHost.active = OTHER; }));
    expect([...hook.result.marked!]).toEqual(['first', 'second']); // as long as nobody opens it anew
    await hook.setOpen(false);
    await hook.setOpen(true);
    expect([...hook.result.marked!]).toEqual(['second']);
    const options = mocks.toast.mock.calls[0][1] as { action: { onClick: () => void } };
    await hook.run(() => options.action.onClick());
    expect([marksHost.marked('progress', 'CN:500000001'), marksHost.marked('progress', OTHER)]).toEqual([['first'], ['second']]);
    await hook.unmount();
  });

  it('resolves an item label when a child view only passes its id', async () => {
    const hook = await mount([], true, (id) => id === 'first' ? '解析出的名称' : undefined);
    await hook.run(() => hook.result.toggle('first'));
    expect(mocks.toast.mock.calls[0][0]).toContain('解析出的名称');
    await hook.unmount();
  });

  it('dismisses the undo toast when the workbench closes and ignores a stale undo', async () => {
    const hook = await mount();
    await hook.run(() => hook.result.toggle('first', '第一项'));
    const options = mocks.toast.mock.calls[0][1] as { action: { onClick: () => void } };

    await hook.setOpen(false);
    expect(mocks.dismiss).toHaveBeenCalledWith('workbench-progress-progress');
    await hook.run(() => options.action.onClick());
    expect(hook.result.marked!.has('first')).toBe(true);

    await hook.unmount();
  });

  it('has nothing to say to a workbench that was closed while it was saved', async () => {
    const hook = await mount();
    await React.act(async () => { hook.result.toggle('first', '第一项'); await hook.setOpen(false); });
    expect(marksHost.marked('progress')).toEqual(['first']);
    expect(mocks.toast).not.toHaveBeenCalled();
    await hook.unmount();
  });

  it('dismisses an active undo toast when the workbench unmounts', async () => {
    const hook = await mount();
    await hook.run(() => hook.result.toggle('first', '第一项'));

    await hook.unmount();

    expect(mocks.dismiss).toHaveBeenCalledWith('workbench-progress-progress');
  });
});
