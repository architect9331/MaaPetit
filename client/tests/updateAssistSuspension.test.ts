import { beforeEach, describe, expect, it, vi } from 'vitest';
import { assistIsOnlyBlocker, updateBlockers } from '@/services/silentUpdater';
import { useAutoInstallOnIdle } from '@/hooks/app/useAutoInstallOnIdle';
import { useAppStore } from '@/stores/appStore';

const mocks = vi.hoisted(() => ({
  assist: false,
  daily: false,
  ready: false,
  cleanup: [] as (() => void)[],
}));

vi.mock('react', async original => ({
  ...await original<typeof import('react')>(),
  useState: () => [mocks.ready, (ready: boolean) => { mocks.ready = ready; }],
  useEffect: (run: () => void | (() => void)) => {
    const stop = run();
    if (stop) mocks.cleanup.push(stop);
  },
}));

vi.mock('@/services/explorationService', () => ({
  useExplorationStore: { subscribe: () => () => {} },
  explorationEnabled: () => mocks.assist,
  explorationOwnsWindow: () => mocks.assist,
  dailyWindowReserved: () => mocks.daily,
  suspendExplorationForUpdate: vi.fn(async () => true),
  resumeExplorationAfterUpdate: vi.fn(),
}));

function setRunningTasks(running: boolean) {
  useAppStore.setState({
    instances: [
      {
        id: 'instance-a',
        label: 'Instance A',
        isRunning: running,
      } as never,
    ],
  });
}

it('leaves a restored package to startup, then handles later downloads on idle', async () => {
  const unmount = () => mocks.cleanup.splice(0).forEach(stop => stop());
  const initial = useAppStore.getState();
  const requestInstall = vi.fn(() => false);
  const invoke = async (cmd: string) => cmd === 'begin_update_install' && requestInstall();
  vi.stubEnv('DEV', false);
  vi.stubGlobal('window', Object.assign(new EventTarget(), {
    setInterval, clearInterval, __TAURI__: {}, __TAURI_INTERNALS__: { invoke },
  }));
  vi.stubGlobal('document', new EventTarget());
  const bindings = {
    projectInterface: { version: '0.2.6' }, loadingState: 'success',
  } as Parameters<typeof useAutoInstallOnIdle>[0];
  try {
    useAppStore.setState({
      basePath: 'fixture', downloadStatus: 'idle', downloadSavePath: 'cache/update.zip',
      updateInfo: { hasUpdate: true, versionName: '0.2.7', releaseNote: '' },
    });
    const setReady = useAutoInstallOnIdle(bindings);
    initial.setDownloadStatus('completed');
    await Promise.resolve();
    expect(requestInstall).not.toHaveBeenCalled();

    setReady(true);
    unmount();
    useAutoInstallOnIdle(bindings);
    initial.setDownloadStatus('idle');
    initial.setDownloadStatus('completed');
    await Promise.resolve();
    expect(requestInstall).toHaveBeenCalledOnce();
  } finally {
    unmount();
    mocks.ready = false;
    useAppStore.setState(initial, true);
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});

describe('update blockers while the resident assist is running', () => {
  beforeEach(() => {
    mocks.assist = false;
    mocks.daily = false;
    setRunningTasks(false);
  });

  it('treats the resident assist as the only blocker when nothing else is running', () => {
    mocks.assist = true;
    expect(assistIsOnlyBlocker(updateBlockers())).toBe(true);
  });

  it('keeps waiting when a queued task is running', () => {
    mocks.assist = true;
    setRunningTasks(true);
    const blockers = updateBlockers();
    expect(blockers.runningTasks).toBe(true);
    expect(assistIsOnlyBlocker(blockers)).toBe(false);
  });

  it('keeps waiting while a daily window is reserved', () => {
    mocks.assist = true;
    mocks.daily = true;
    expect(assistIsOnlyBlocker(updateBlockers())).toBe(false);
  });

  it('does not pre-empt the assist when it is not running', () => {
    expect(updateBlockers().assist).toBe(false);
    expect(assistIsOnlyBlocker(updateBlockers())).toBe(false);
  });
});
