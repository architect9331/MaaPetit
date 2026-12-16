import { describe, expect, it, vi } from 'vitest';
import {
  applyHeartbeatReady,
  applyPairSubmitOutcome,
  applyQrRenderResult,
  buildPairingUrl,
  clearInviteState,
  CLOSED_QR_PANEL,
  closeQrPanel,
  consumePairingCodeFromLocation,
  createInitialInviteState,
  extractPairingCodeFromHash,
  getLanPairingTarget,
  isSupportedLanIpv4,
  isValidPairingCode,
  receiveHashInvite,
  reconcileQrPanel,
  toggleQrPanel,
} from '@/utils/pairingUrl';
import type { WebServerInfo } from '@/components/settings/WebServerSection';

const CODE_A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijk012345';
const CODE_B = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefg';

const lanInfo: WebServerInfo = {
  running: true,
  port: 12701,
  allowLanAccess: true,
  lanAddresses: [
    { ip: '192.168.1.50', name: 'Wi-Fi' },
    { ip: '10.0.0.8', name: 'Ethernet' },
  ],
};

describe('pairingUrl validation and target derivation', () => {
  it('accepts only non-loopback IPv4 ranges supported by maapetit-web', () => {
    for (const ok of ['10.0.0.1', '172.16.0.5', '172.31.255.254', '192.168.1.50', '169.254.1.2', '100.64.0.1', '100.127.255.1']) {
      expect(isSupportedLanIpv4(ok), ok).toBe(true);
    }
    for (const bad of ['127.0.0.1', '127.0.0.2', '0.0.0.0', '8.8.8.8', '172.15.0.1', '172.32.0.1', '100.63.0.1', '100.128.0.1', '::1', 'fe80::1', '192.168.1.256', '01.2.3.4']) {
      expect(isSupportedLanIpv4(bad), bad).toBe(false);
    }
  });

  it('derives LAN pairing target only from healthy active non-loopback LAN listeners', () => {
    expect(getLanPairingTarget(lanInfo, '10.0.0.8')).toEqual({
      ip: '10.0.0.8',
      port: 12701,
      address: 'http://10.0.0.8:12701',
      name: 'Ethernet',
    });
    expect(getLanPairingTarget(lanInfo, '192.168.99.99')).toEqual({
      ip: '192.168.1.50',
      port: 12701,
      address: 'http://192.168.1.50:12701',
      name: 'Wi-Fi',
    });
    expect(getLanPairingTarget(lanInfo, '192.168.1.50', true)).toBeNull();
    expect(getLanPairingTarget(null)).toBeNull();
    expect(getLanPairingTarget({ ...lanInfo, running: false, port: null })).toBeNull();
    expect(getLanPairingTarget({ ...lanInfo, allowLanAccess: false })).toBeNull();
    expect(getLanPairingTarget({ ...lanInfo, lanAddresses: [] })).toBeNull();
    expect(getLanPairingTarget({ ...lanInfo, lanAddresses: [{ ip: '127.0.0.1', name: 'Loopback' }] })).toBeNull();
    expect(getLanPairingTarget({ ...lanInfo, lanAddresses: [{ ip: '8.8.8.8', name: 'Public' }] })).toBeNull();
  });

  it('strictly enforces 43-char Base64URL codes and LAN IPv4 authority', () => {
    expect(isValidPairingCode(CODE_A)).toBe(true);
    expect(isValidPairingCode('short')).toBe(false);
    expect(isValidPairingCode(`${CODE_A}x`)).toBe(false);
    expect(isValidPairingCode(`${CODE_A.slice(0, 42)} `)).toBe(false);

    expect(buildPairingUrl('http://192.168.1.50:12701/', CODE_A)).toBe(
      `http://192.168.1.50:12701/#pair=${CODE_A}`,
    );
    for (const badBase of [
      'javascript:alert(1)',
      'http://192.168.1.50:12701/?x=1',
      'http://evil.com\\192.168.1.50:12701',
      'http://:12701',
      'http://192.168.1.50:0',
      'http://192.168.1.50:65536',
      'http://192.168.1.50:abc',
      'http://127.0.0.1:12701',
      'http://8.8.8.8:12701',
      'http://[::1]:12701',
      'http://user@192.168.1.50:12701',
      'http://192.168.1.50:12701/path',
    ]) {
      expect(buildPairingUrl(badBase, CODE_A), badBase).toBeNull();
    }
    expect(buildPairingUrl('http://192.168.1.50:12701', 'bad')).toBeNull();
  });

  it('extracts pairing code from #pair= hash only and preserves unrelated hashes', () => {
    expect(extractPairingCodeFromHash(`#pair=${CODE_A}`)).toBe(CODE_A);
    expect(extractPairingCodeFromHash(`#pair=${encodeURIComponent(CODE_A)}`)).toBe(CODE_A);
    expect(extractPairingCodeFromHash('#section-webserver')).toBeNull();
    expect(extractPairingCodeFromHash('#pair=too-short')).toBeNull();
    expect(extractPairingCodeFromHash('')).toBeNull();

    const replaceState = vi.fn();
    const state = { tab: 'home' };
    expect(
      consumePairingCodeFromLocation(
        { pathname: '/', search: '?lang=zh', hash: `#pair=${CODE_A}` },
        { state, replaceState },
      ),
    ).toBe(CODE_A);
    expect(replaceState).toHaveBeenCalledTimes(1);
    expect(replaceState).toHaveBeenCalledWith(state, '', '/?lang=zh');

    const replaceUnrelated = vi.fn();
    expect(
      consumePairingCodeFromLocation(
        { pathname: '/', search: '', hash: '#section-webserver' },
        { state: null, replaceState: replaceUnrelated },
      ),
    ).toBeNull();
    expect(replaceUnrelated).not.toHaveBeenCalled();
  });
});

describe('Desktop QR panel state machine', () => {
  const urlWifi = `http://192.168.1.50:12701/#pair=${CODE_A}`;
  const urlEth = `http://10.0.0.8:12701/#pair=${CODE_A}`;

  it('clears sensitive SVG immediately on hide and prevents stale NIC image flashes', () => {
    let panel = CLOSED_QR_PANEL;
    panel = toggleQrPanel(panel, urlWifi, true);
    expect(panel).toEqual({ open: true, status: 'loading', url: urlWifi, image: null });

    panel = applyQrRenderResult(panel, urlWifi, { ok: true, image: 'data:image/svg+xml;base64,WIFI' });
    expect(panel).toEqual({ open: true, status: 'ready', url: urlWifi, image: 'data:image/svg+xml;base64,WIFI' });

    // Switching NIC drops the previous image immediately until the new QR renders.
    panel = reconcileQrPanel(panel, { pairingUrl: urlEth, canShow: true, hidden: false });
    expect(panel).toEqual({ open: true, status: 'loading', url: urlEth, image: null });

    // Late response for the previous NIC is ignored.
    panel = applyQrRenderResult(panel, urlWifi, { ok: true, image: 'data:image/svg+xml;base64,STALE' });
    expect(panel).toEqual({ open: true, status: 'loading', url: urlEth, image: null });

    panel = applyQrRenderResult(panel, urlEth, { ok: true, image: 'data:image/svg+xml;base64,ETH' });
    expect(panel).toEqual({ open: true, status: 'ready', url: urlEth, image: 'data:image/svg+xml;base64,ETH' });

    // Manual hide wipes the base64 SVG from memory immediately.
    panel = toggleQrPanel(panel, urlEth, true);
    expect(panel).toEqual(CLOSED_QR_PANEL);
  });

  it('auto-collapses on polling failure, hidden window, or expiry and stays closed after recovery', () => {
    const ready = applyQrRenderResult(
      toggleQrPanel(CLOSED_QR_PANEL, urlWifi, true),
      urlWifi,
      { ok: true, image: 'data:image/svg+xml;base64,WIFI' },
    );

    // Server info or session poll failure collapses and clears SVG.
    const afterPollFail = reconcileQrPanel(ready, { pairingUrl: null, canShow: false, hidden: false });
    expect(afterPollFail).toEqual(CLOSED_QR_PANEL);
    // Recovery does not auto-reopen QR.
    expect(reconcileQrPanel(afterPollFail, { pairingUrl: urlWifi, canShow: true, hidden: false })).toEqual(CLOSED_QR_PANEL);

    // Document hidden collapses QR.
    expect(reconcileQrPanel(ready, { pairingUrl: urlWifi, canShow: true, hidden: true })).toEqual(CLOSED_QR_PANEL);

    // Regeneration / explicit close clears QR.
    expect(closeQrPanel()).toEqual(CLOSED_QR_PANEL);
  });
});

describe('BrowserSession pairing invite state machine', () => {
  it('handles initial invite, heartbeat ready discard, and manual fallback cleanly', () => {
    const initial = createInitialInviteState(CODE_A);
    expect(initial).toEqual({ code: CODE_A, version: 1, errorKey: null });

    // Already signed-in session discards invite and clears any error.
    const withErr = applyPairSubmitOutcome(initial, {
      submittedVersion: initial.version,
      fromInvite: true,
      sessionReady: false,
      outcome: 'unavailable',
    });
    expect(withErr.errorKey).toBe('unavailable');
    expect(applyHeartbeatReady(withErr)).toEqual({ code: null, version: 2, errorKey: null });

    // Hash invite arriving while already signed in is discarded immediately.
    expect(receiveHashInvite({ code: null, version: 2, errorKey: null }, CODE_B, true)).toEqual({
      code: null,
      version: 3,
      errorKey: null,
    });
  });

  it('prevents stale 401 or error from an earlier invite submission from wiping a newer hashchange invite', () => {
    const inviteA = createInitialInviteState(CODE_A);
    const submittedVersionA = inviteA.version;

    // While submit(CODE_A) is in flight, hashchange delivers CODE_B.
    const inviteB = receiveHashInvite(inviteA, CODE_B, false);
    expect(inviteB).toEqual({ code: CODE_B, version: 2, errorKey: null });

    // Stale 401 from CODE_A must NOT clear CODE_B or attach an error to CODE_B.
    const afterStale401 = applyPairSubmitOutcome(inviteB, {
      submittedVersion: submittedVersionA,
      fromInvite: true,
      sessionReady: false,
      outcome: 'invalidCode',
    });
    expect(afterStale401).toEqual(inviteB);

    // Stale error arriving after user switched to manual mode must also be ignored.
    const manual = clearInviteState(inviteB);
    expect(
      applyPairSubmitOutcome(manual, {
        submittedVersion: inviteB.version,
        fromInvite: true,
        sessionReady: false,
        outcome: 'unavailable',
      }),
    ).toEqual(manual);

    // Current invite returning 401 clears itself and reports invalidCode.
    const expired = applyPairSubmitOutcome(inviteB, {
      submittedVersion: inviteB.version,
      fromInvite: true,
      sessionReady: false,
      outcome: 'invalidCode',
    });
    expect(expired.code).toBeNull();
    expect(expired.errorKey).toBe('invalidCode');
  });
});
