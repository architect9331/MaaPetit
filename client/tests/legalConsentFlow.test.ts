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

  it('persists consent, applies telemetry choices, clears legalConsentSaving, and initializes default instance when needed', async () => {
    let savingDuringFlush = false;
    flushSaveConfigAsyncMock.mockImplementationOnce(async () => {
      savingDuringFlush = useAppStore.getState().legalConsentSaving;
    });

    const ok = await commitLegalConsentAndSync(
      {
        ...DEFAULT_TELEMETRY_CHOICES,
        diagnostics: true,
      },
      { welcomeShownHash: 'hash-v2' },
    );

    expect(ok).toBe(true);
    expect(savingDuringFlush).toBe(true);
    expect(flushSaveConfigAsyncMock).toHaveBeenCalledTimes(1);
    const state = useAppStore.getState();
    expect(state.legalConsentSaving).toBe(false);
    expect(state.legalConsent).toBeDefined();
    expect(state.welcomeShownHash).toBe('hash-v2');
    expect(state.helpImproveSoftware).toBe(true);
    expect(state.helpImproveUsageTelemetry).toBe(false);
    expect(state.instances.length).toBe(1);
  });

  it('does not toggle global legalConsentSaving when keepGlobalModal is false (e.g. PrivacySection dismissible reconfirm)', async () => {
    let savingDuringFlush = false;
    flushSaveConfigAsyncMock.mockImplementationOnce(async () => {
      savingDuringFlush = useAppStore.getState().legalConsentSaving;
    });

    const ok = await commitLegalConsentAndSync(
      { ...DEFAULT_TELEMETRY_CHOICES, usageTelemetry: true },
      { keepGlobalModal: false },
    );

    expect(ok).toBe(true);
    expect(savingDuringFlush).toBe(false);
    expect(useAppStore.getState().legalConsentSaving).toBe(false);
    expect(useAppStore.getState().helpImproveUsageTelemetry).toBe(true);
  });

  it('rolls back welcomeShownHash and leaves setupVersion unchanged when flushSaveConfigAsync fails', async () => {
    useAppStore.setState({ welcomeShownHash: 'old-hash', setupVersion: 0 });
    flushSaveConfigAsyncMock.mockRejectedValueOnce(new Error('disk full'));

    const ok = await commitLegalConsentAndSync(DEFAULT_TELEMETRY_CHOICES, {
      keepGlobalModal: false,
      welcomeShownHash: 'new-hash',
      setupVersion: SETUP_VERSION,
    });

    expect(ok).toBe(false);
    expect(useAppStore.getState().welcomeShownHash).toBe('old-hash');
    expect(useAppStore.getState().setupVersion).toBe(0);
    expect(useAppStore.getState().legalConsent).toBeUndefined();
  });

  it('advances and flushes setupVersion only after legal consent persists', async () => {
    useAppStore.setState({ setupVersion: 0 });

    const ok = await commitLegalConsentAndSync(DEFAULT_TELEMETRY_CHOICES, {
      keepGlobalModal: false,
      welcomeShownHash: 'welcome-hash',
      setupVersion: SETUP_VERSION,
    });

    expect(ok).toBe(true);
    expect(flushSaveConfigAsyncMock).toHaveBeenCalledTimes(2);
    expect(useAppStore.getState().setupVersion).toBe(SETUP_VERSION);
    expect(useAppStore.getState().welcomeShownHash).toBe('welcome-hash');
  });

  it('skips initial instance creation until required legal consent is accepted', () => {
    ensureInitialInstancesIfNeeded();
    expect(useAppStore.getState().instances.length).toBe(0);

    useAppStore.setState({ legalConsent: buildCurrentLegalConsent(1767000000000) });
    ensureInitialInstancesIfNeeded();
    expect(useAppStore.getState().instances.length).toBe(1);
  });
});
