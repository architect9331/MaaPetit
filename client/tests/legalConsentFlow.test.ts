import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_TELEMETRY_CHOICES,
  commitLegalConsentAndSync,
  ensureInitialInstancesIfNeeded,
} from '@/flows/legalConsentFlow';
import { useAppStore } from '@/stores/appStore';
import { SETUP_VERSION, buildCurrentLegalConsent } from '@/utils/legalProtocols';

const { flushSaveConfigAsyncMock } = vi.hoisted(() => ({
  flushSaveConfigAsyncMock: vi.fn<() => Promise<void>>(),
}));

vi.mock('@/stores/telemetrySwitch', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/stores/telemetrySwitch')>();
  return {
    ...actual,
    isTelemetryBlockedByBuild: () => false,
    setTelemetryEnabled: vi.fn(),
  };
});

vi.mock('@/stores/appStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/stores/appStore')>();
  return {
    ...actual,
    flushSaveConfigAsync: flushSaveConfigAsyncMock,
  };
});

describe('legalConsentFlow', () => {
  beforeEach(() => {
    flushSaveConfigAsyncMock.mockReset();
    flushSaveConfigAsyncMock.mockResolvedValue(undefined);
    useAppStore.setState({
      configPersistenceReady: true,
      projectInterface: {
        interface_version: 2,
        name: 'MaaPetit',
        version: 'v0.3.0',
        controller: [],
        resource: [],
        task: [],
      },
      dataPath: 'data',
      setupVersion: SETUP_VERSION,
      onboardingCompleted: true,
      presetInitialized: false,
      instances: [],
      activeInstanceId: null,
      legalConsent: undefined,
      helpImproveSoftware: false,
      helpImproveUsageTelemetry: false,
      helpImproveCoastalSamples: false,
    });
  });

  it('returns false without mutating store when config persistence is not ready', async () => {
    useAppStore.setState({ configPersistenceReady: false });

    const ok = await commitLegalConsentAndSync({
      diagnostics: true,
      usageTelemetry: true,
      coastalSamples: false,
    });

    expect(ok).toBe(false);
    expect(flushSaveConfigAsyncMock).not.toHaveBeenCalled();
    expect(useAppStore.getState().legalConsent).toBeUndefined();
    expect(useAppStore.getState().helpImproveSoftware).toBe(false);
  });

  it('rolls back legalConsent and telemetry flags when flushSaveConfigAsync fails and keeps legalConsentSaving true while saving', async () => {
    let savingDuringFlush = false;
    flushSaveConfigAsyncMock.mockImplementationOnce(async () => {
      savingDuringFlush = useAppStore.getState().legalConsentSaving;
      throw new Error('disk full');
    });

    const ok = await commitLegalConsentAndSync({
      diagnostics: true,
      usageTelemetry: false,
      coastalSamples: true,
    });

    expect(ok).toBe(false);
    expect(savingDuringFlush).toBe(true);
    expect(useAppStore.getState().legalConsentSaving).toBe(false);
    expect(useAppStore.getState().legalConsent).toBeUndefined();
    expect(useAppStore.getState().helpImproveSoftware).toBe(false);
    expect(useAppStore.getState().helpImproveCoastalSamples).toBe(false);
  });

  it('persists consent, applies telemetry choices, and initializes default instance when needed', async () => {
    const ok = await commitLegalConsentAndSync({
      ...DEFAULT_TELEMETRY_CHOICES,
      diagnostics: true,
    });

    expect(ok).toBe(true);
    expect(flushSaveConfigAsyncMock).toHaveBeenCalledTimes(1);
    const state = useAppStore.getState();
    expect(state.legalConsent).toBeDefined();
    expect(state.helpImproveSoftware).toBe(true);
    expect(state.helpImproveUsageTelemetry).toBe(false);
    expect(state.instances.length).toBe(1);
  });

  it('skips initial instance creation until required legal consent is accepted', () => {
    ensureInitialInstancesIfNeeded();
    expect(useAppStore.getState().instances.length).toBe(0);

    useAppStore.setState({ legalConsent: buildCurrentLegalConsent(1767000000000) });
    ensureInitialInstancesIfNeeded();
    expect(useAppStore.getState().instances.length).toBe(1);
  });
});
