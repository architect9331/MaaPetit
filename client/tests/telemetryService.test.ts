import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  invoke: vi.fn<(cmd: string, args?: Record<string, unknown>) => Promise<unknown>>(
    async () => undefined,
  ),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: h.invoke,
}));

import {
  flushPendingTelemetryToggle,
  initTelemetry,
  setTelemetryEnabled,
  type TelemetryInitConfig,
} from '../src/services/telemetryService';

function setTauriEnv(enabled: boolean): void {
  const g = globalThis as Record<string, unknown>;
  const win = (g.window ?? {}) as Record<string, unknown>;
  g.window = win;
  if (enabled) {
    win.__TAURI__ = {};
  } else {
    delete win.__TAURI__;
  }
}

function makeInitConfig(overrides: Partial<TelemetryInitConfig> = {}): TelemetryInitConfig {
  return {
    dsn: 'https://public@example.ingest.sentry.io/1',
    enabled: true,
    routeTelemetryEnabled: true,
    release: 'MXU@2.7.1+MaaPetit@0.2.4',
    environment: 'production',
    tracing: true,
    tracesSampleRate: 1.0,
    nodeTraceSampleRate: 1.0,
    failureAttachmentsSampleRate: 1.0,
    appName: 'MaaPetit',
    appVersion: '0.2.4',
    mxuVersion: '2.7.1',
    ...overrides,
  };
}

describe('telemetryService', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    h.invoke.mockReset();
    h.invoke.mockResolvedValue(undefined);
    setTauriEnv(true);
  });

  afterEach(async () => {
    await flushPendingTelemetryToggle();
    vi.useRealTimers();
    setTauriEnv(false);
  });

  it('coalesces rapid toggle clicks into a single IPC call with the latest state', async () => {
    const p1 = setTelemetryEnabled(false, false);
    const p2 = setTelemetryEnabled(false, true);
    const p3 = setTelemetryEnabled(false, false);
    const p4 = setTelemetryEnabled(false, true);

    expect(h.invoke).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(180);
    await Promise.all([p1, p2, p3, p4]);

    expect(h.invoke).toHaveBeenCalledTimes(1);
    expect(h.invoke).toHaveBeenCalledWith('telemetry_set_enabled', {
      enabled: false,
      routeTelemetryEnabled: true,
    });
  });

  it('serializes toggles that arrive while an earlier invoke is in flight and keeps latest state', async () => {
    let releaseFirst: (() => void) | null = null;
    h.invoke.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          releaseFirst = resolve;
        }),
    );

    const first = setTelemetryEnabled(false, false);
    await vi.advanceTimersByTimeAsync(180);
    expect(h.invoke).toHaveBeenCalledTimes(1);

    // 在途请求尚未返回时继续快速切换，合并为最新一次状态且不并发调用
    const second = setTelemetryEnabled(false, true);
    const third = setTelemetryEnabled(false, false);
    const fourth = setTelemetryEnabled(true, false);

    await vi.advanceTimersByTimeAsync(180);
    expect(h.invoke).toHaveBeenCalledTimes(1);

    releaseFirst!();
    await Promise.all([first, second, third, fourth]);

    expect(h.invoke).toHaveBeenCalledTimes(2);
    expect(h.invoke).toHaveBeenNthCalledWith(2, 'telemetry_set_enabled', {
      enabled: true,
      routeTelemetryEnabled: false,
    });
  });

  it('waits for in-flight initTelemetry before dispatching a queued toggle', async () => {
    const order: string[] = [];
    let releaseInit: (() => void) | null = null;
    h.invoke.mockImplementation((cmd) => {
      order.push(cmd);
      if (cmd === 'telemetry_init') {
        return new Promise<void>((resolve) => {
          releaseInit = resolve;
        });
      }
      return Promise.resolve(undefined);
    });

    const initPromise = initTelemetry(makeInitConfig());
    const togglePromise = setTelemetryEnabled(false, false);

    await vi.advanceTimersByTimeAsync(180);
    expect(order).toEqual(['telemetry_init']);

    releaseInit!();
    await Promise.all([initPromise, togglePromise]);
    expect(order).toEqual(['telemetry_init', 'telemetry_set_enabled']);
  });

  it('flushes a pending debounced toggle immediately when requested', async () => {
    const p = setTelemetryEnabled(false, false);
    expect(h.invoke).not.toHaveBeenCalled();

    await flushPendingTelemetryToggle();
    await p;

    expect(h.invoke).toHaveBeenCalledTimes(1);
    expect(h.invoke).toHaveBeenCalledWith('telemetry_set_enabled', {
      enabled: false,
      routeTelemetryEnabled: false,
    });
  });

  it('is a no-op outside Tauri environment', async () => {
    setTauriEnv(false);
    await setTelemetryEnabled(false, false);
    await vi.advanceTimersByTimeAsync(300);
    expect(h.invoke).not.toHaveBeenCalled();
  });
});
