import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FirstRunSetup } from '@/components/FirstRunSetup';
import { needsFirstRunSetup, SETUP_VERSION, SETUP_VERSION_NOTICE } from '@/hooks/app/useAppBindings';
import { useAppStore } from '@/stores/appStore';
import { TELEMETRY_POLICY_VERSION } from '@/stores/telemetrySwitch';
import { makeWorkbenchDom } from './stubs/workbenchDom';

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(async () => undefined),
  isTauri: vi.fn(() => true),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en-US' } }),
}));
vi.mock('@/utils/paths', async (original) => ({
  ...(await original<object>()),
  isTauri: () => mocks.isTauri(),
}));
vi.mock('@tauri-apps/api/core', () => ({
  invoke: mocks.invoke,
}));
vi.mock('@/stores/configFile', async (original) => ({
  ...(await original<object>()),
  saveConfig: vi.fn(async () => ({ ok: true })),
}));
vi.mock('@/components/ui/Modal', () => ({
  ModalPortal: ({ children }: { children: unknown }) => children,
  useModalFocusTrap: () => undefined,
}));
vi.mock('@/components/TitleBar', () => ({
  TitleBar: () => null,
}));

const releaseInterface = {
  interface_version: 2,
  name: 'MaaPetit',
  version: '1.0.0',
  controller: [],
  resource: [],
  task: [],
};

const debugInterface = {
  ...releaseInterface,
  version: 'DEBUG_VERSION',
};

function mountSetup() {
  const dom = makeWorkbenchDom();
  vi.stubGlobal('document', dom.document);
  vi.stubGlobal(
    'window',
    Object.assign(dom.document.defaultView, {
      location: new URL('http://127.0.0.1:12701/'),
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    }),
  );
  const container = dom.document.createElement('div');
  dom.document.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  return { container, root };
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubEnv('DEV', false);
  mocks.invoke.mockReset();
  mocks.isTauri.mockReturnValue(true);
  useAppStore.setState(useAppStore.getInitialState(), true);
  useAppStore.setState({
    projectInterface: releaseInterface,
    configPersistenceReady: true,
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('first-run and upgrade privacy onboarding', () => {
  it('requires setup for brand-new users and setupVersion 1 upgrades without valid consent', () => {
    expect(needsFirstRunSetup(0, releaseInterface, undefined)).toBe(true);
    expect(needsFirstRunSetup(SETUP_VERSION_NOTICE, releaseInterface, undefined)).toBe(true);
    expect(needsFirstRunSetup(SETUP_VERSION_NOTICE, debugInterface, undefined)).toBe(false);
    expect(needsFirstRunSetup(SETUP_VERSION_NOTICE, null, undefined)).toBe(false);
    expect(
      needsFirstRunSetup(SETUP_VERSION_NOTICE, releaseInterface, {
        policyVersion: TELEMETRY_POLICY_VERSION,
        confirmedAt: 1_700_000_000_000,
      }),
    ).toBe(false);
    expect(needsFirstRunSetup(SETUP_VERSION, releaseInterface, undefined)).toBe(false);

    mocks.isTauri.mockReturnValue(false);
    expect(needsFirstRunSetup(SETUP_VERSION_NOTICE, releaseInterface, undefined)).toBe(false);
  });

  it('commits independent telemetry preferences with consent and supports disable-all', async () => {
    const before = useAppStore.getState();
    expect(before.helpImproveSoftware).toBe(false);
    expect(before.helpImproveUsageTelemetry).toBe(false);
    expect(before.helpImproveCoastalSamples).toBe(false);
    expect(before.telemetryConsent).toBeUndefined();

    useAppStore.getState().applyTelemetryPreferences({
      helpImproveSoftware: false,
      helpImproveUsageTelemetry: true,
      helpImproveCoastalSamples: false,
    });

    const afterApply = useAppStore.getState();
    expect(afterApply.helpImproveSoftware).toBe(false);
    expect(afterApply.helpImproveUsageTelemetry).toBe(true);
    expect(afterApply.helpImproveCoastalSamples).toBe(false);
    expect(afterApply.telemetryConsent?.policyVersion).toBe(TELEMETRY_POLICY_VERSION);
    expect(typeof afterApply.telemetryConsent?.confirmedAt).toBe('number');
    await vi.waitFor(() => {
      expect(mocks.invoke).toHaveBeenCalledWith('telemetry_set_enabled', { enabled: false, routeTelemetryEnabled: false });
    });

    useAppStore.getState().disableAllHelpImprove();
    const afterDisable = useAppStore.getState();
    expect(afterDisable.helpImproveSoftware).toBe(false);
    expect(afterDisable.helpImproveUsageTelemetry).toBe(false);
    expect(afterDisable.helpImproveCoastalSamples).toBe(false);
  });

  it('shows only the privacy step for upgraded users, keeps switches off by default, and commits on finish', async () => {
    useAppStore.setState({
      onboardingCompleted: true,
      setupVersion: SETUP_VERSION_NOTICE,
    });

    const { container, root } = mountSetup();

    await act(async () => {
      root.render(createElement(FirstRunSetup));
    });

    const text = container.textContent ?? '';
    expect(text).toContain('firstRun.privacyTitle');
    expect(text).toContain('firstRun.privacyUpgradeBanner');

    const buttons = Array.from(container.querySelectorAll('button')) as HTMLButtonElement[];
    const switches = buttons.filter((btn) => btn.getAttribute('role') === 'switch');
    expect(switches).toHaveLength(3);
    expect(switches.map((btn) => btn.getAttribute('aria-checked'))).toEqual(['false', 'false', 'false']);

    // Toggling locally in the wizard must not mutate the store before finishing.
    await act(async () => {
      switches[1].click();
    });
    expect(switches.map((btn) => btn.getAttribute('aria-checked'))).toEqual(['false', 'true', 'false']);
    expect(useAppStore.getState().helpImproveUsageTelemetry).toBe(false);
    expect(useAppStore.getState().telemetryConsent).toBeUndefined();

    const finishBtn = buttons.find((btn) => btn.textContent?.includes('firstRun.privacyConfirmContinue'));
    expect(finishBtn).toBeTruthy();

    await act(async () => {
      finishBtn!.click();
    });

    const finalState = useAppStore.getState();
    expect(finalState.setupVersion).toBe(SETUP_VERSION);
    expect(finalState.onboardingCompleted).toBe(true);
    expect(finalState.helpImproveSoftware).toBe(false);
    expect(finalState.helpImproveUsageTelemetry).toBe(true);
    expect(finalState.helpImproveCoastalSamples).toBe(false);
    expect(finalState.telemetryConsent?.policyVersion).toBe(TELEMETRY_POLICY_VERSION);

    await act(async () => {
      root.unmount();
    });
  });

  it('keeps telemetryConsent undefined when upgraded user confirms with all switches off', async () => {
    useAppStore.setState({
      onboardingCompleted: true,
      setupVersion: SETUP_VERSION_NOTICE,
    });

    const { container, root } = mountSetup();

    await act(async () => {
      root.render(createElement(FirstRunSetup));
    });

    const buttons = Array.from(container.querySelectorAll('button')) as HTMLButtonElement[];
    const finishBtn = buttons.find((btn) => btn.textContent?.includes('firstRun.privacyConfirmContinue'));
    expect(finishBtn).toBeTruthy();

    await act(async () => {
      finishBtn!.click();
    });

    const finalState = useAppStore.getState();
    expect(finalState.setupVersion).toBe(SETUP_VERSION);
    expect(finalState.helpImproveSoftware).toBe(false);
    expect(finalState.helpImproveUsageTelemetry).toBe(false);
    expect(finalState.helpImproveCoastalSamples).toBe(false);
    expect(finalState.telemetryConsent).toBeUndefined();

    await act(async () => {
      root.unmount();
    });
  });

  it('falls back cleanly to activeStep when steps shrink from new-user flow to upgrade privacy step', async () => {
    useAppStore.setState({
      onboardingCompleted: false,
      setupVersion: 0,
    });

    const { container, root } = mountSetup();

    await act(async () => {
      root.render(createElement(FirstRunSetup));
    });

    expect(container.textContent ?? '').not.toContain('firstRun.privacyUpgradeBanner');

    // Simulate async config hydration narrowing the wizard to upgrade privacy-only mode.
    await act(async () => {
      useAppStore.setState({
        onboardingCompleted: true,
        setupVersion: SETUP_VERSION_NOTICE,
      });
    });

    expect(container.textContent ?? '').toContain('firstRun.privacyTitle');
    expect(container.textContent ?? '').toContain('firstRun.privacyUpgradeBanner');

    await act(async () => {
      root.unmount();
    });
  });
});
