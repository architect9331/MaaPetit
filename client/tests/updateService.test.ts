import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { exists } from '@tauri-apps/plugin-fs';
const { openPathMock, invokeMock, relaunchMock } = vi.hoisted(() => ({
  openPathMock: vi.fn(),
  invokeMock: vi.fn(),
  relaunchMock: vi.fn(),
}));

vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));
vi.mock('@tauri-apps/plugin-fs', () => ({ exists: vi.fn() }));
vi.mock('@tauri-apps/plugin-opener', () => ({ openPath: openPathMock }));
vi.mock('@tauri-apps/plugin-process', () => ({ relaunch: relaunchMock }));
vi.mock('@/services/configService', () => ({ backupConfigBeforeUpdate: async () => {} }));
vi.mock('@/stores/appStore', () => ({
  useAppStore: { getState: () => ({ backendOS: 'windows', backendArch: 'x86_64' }) },
  flushSaveConfigAsync: async () => {},
}));

import { installUpdate, restartApp, matchGitHubAsset, extractChangelogForVersion, resolveUpdateCompletion, peekUpdateCompleteInfo,
  getPendingUpdateInfo, savePendingUpdateInfo, clearPendingUpdateInfo,
  saveUpdateCompleteInfo, clearUpdateCompleteInfo, consumeUpdateCompleteInfo, getLastSeenAppVersion, setLastSeenAppVersion } from '@/services/updateService';
const info = { previousVersion: '0.2.1', newVersion: '0.2.2', releaseNote: '', timestamp: 1 };
beforeEach(() => {
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) });
});
afterEach(() => vi.unstubAllGlobals());
describe('runtime package selection', () => {
  it.each([0, 100])('prefers the runtime archive even when setup comes first and size=%s', async size => {
    const asset = (name: string, bytes = size) => ({ name, size: bytes, browser_download_url: 'https://example.invalid/' + name });
    const assets = [asset('MaaPetit-v0.2.2-win-x86_64-setup.exe', size * 2), asset('MaaPetit-v0.2.2-source.zip'),
      asset('MaaPetit-v0.2.2-from-v0.2.1.patch.zip'), asset('MaaPetit-v0.2.2-win-x86_64.zip')];
    expect((await matchGitHubAsset(assets))?.name).toBe('MaaPetit-v0.2.2-win-x86_64.zip');
    expect((await matchGitHubAsset([assets[0]]))?.name).toContain('-setup.exe');
  });
});
describe('pending update recovery', () => {
  const beta = { versionName: 'v0.3.0-beta.3', channel: 'beta', releaseNote: '', downloadSavePath: 'beta.zip', timestamp: 1 };
  const stable = { ...beta, versionName: 'v0.3.0', channel: 'stable', downloadSavePath: 'stable.zip', timestamp: 2 };
  beforeEach(() => { vi.mocked(exists).mockReset().mockResolvedValue(true); });

  it.each([beta, { ...beta, channel: undefined }, { ...beta, versionName: 'v0.3.0-rc.1', channel: 'stable' }])(
    'discards a cached prerelease on the stable channel: %j', async info => {
      savePendingUpdateInfo(info);
      await expect(getPendingUpdateInfo('v0.2.6', 'stable')).resolves.toBeNull();
      await expect(getPendingUpdateInfo('v0.2.6', 'beta')).resolves.toBeNull();
    },
  );

  it.each([beta, stable])('continues to accept %j on the beta channel', async info => {
    savePendingUpdateInfo(info);
    await expect(getPendingUpdateInfo('v0.2.6', 'beta')).resolves.toEqual(info);
  });

  it('does not restore a package cleared while checking its file', async () => {
    savePendingUpdateInfo(beta);
    const reading = getPendingUpdateInfo('v0.2.6');
    clearPendingUpdateInfo();
    await expect(reading).resolves.toBeNull();
  });

  it('does not move a replacement package at the same path into the old folder', async () => {
    savePendingUpdateInfo(beta);
    const reading = getPendingUpdateInfo(beta.versionName, 'beta');
    const replacement = { ...stable, downloadSavePath: beta.downloadSavePath };
    savePendingUpdateInfo(replacement);
    await expect(reading).resolves.toBeNull();
    expect(invokeMock).not.toHaveBeenCalledWith('move_file_to_old', { filePath: beta.downloadSavePath });
    await expect(getPendingUpdateInfo(beta.versionName, 'stable')).resolves.toEqual(replacement);
  });

  it.each(['present', 'missing', 'error'])('keeps a newer record when the previous file is %s', async result => {
    if (result === 'error') vi.mocked(exists).mockRejectedValueOnce(new Error('read failed'));
    else vi.mocked(exists).mockResolvedValueOnce(result === 'present');
    savePendingUpdateInfo(beta);
    const reading = getPendingUpdateInfo('v0.2.6');
    savePendingUpdateInfo(stable);
    await expect(reading).resolves.toBeNull();
    await expect(getPendingUpdateInfo('v0.2.6')).resolves.toEqual(stable);
  });
});

describe('post-upgrade release notes', () => {
  it('keeps startup IPC paths relative and guards empty/debug version recording', () => {
    const app = readFileSync(new URL('../src/hooks/app/useAppStartup.ts', import.meta.url), 'utf8');
    expect(app).toMatch(/invoke<string>\('read_local_file', \{ filename: 'CHANGELOG\.md' \}\)/);
    expect(app).toMatch(/if \(!autoStart && currentVersionNow && !isDebugVersion\(currentVersionNow\)\)\s*\{\s*const pending = peekUpdateCompleteInfo/);
    expect(app).toMatch(/else if \(currentVersionNow && !isDebugVersion\(currentVersionNow\)\)\s*\{\s*setLastSeenAppVersion\(currentVersionNow\)/);
  });
  const changelog = '\uFEFF# Changes\r\n\r\n## [v0.2.2] - today\r\n### Added\r\n- **Silent** updates\r\n\r\n## [0.2.1]\r\n- old\r\n';
  it.each(['DEBUG_VERSION', '0.3.0-ci.123', ''])('rejects current version %j with or without pending notes and preserves the stable upgrade cursor', version => {
    setLastSeenAppVersion('0.2.1');
    for (const pending of [null, info, { ...info, newVersion: version }, { ...info, requireVersionCheck: true }]) {
      if (pending) saveUpdateCompleteInfo(pending); else clearUpdateCompleteInfo();
      const complete = resolveUpdateCompletion(version, getLastSeenAppVersion(), peekUpdateCompleteInfo(), changelog, false);
      expect(complete).toBeNull();
      if (complete) setLastSeenAppVersion(complete.newVersion);
      expect(getLastSeenAppVersion()).toBe('0.2.1');
      expect(peekUpdateCompleteInfo()).toEqual(pending);
    }
    clearUpdateCompleteInfo();
    const stable = resolveUpdateCompletion('0.2.2', getLastSeenAppVersion(), null, changelog, false);
    expect(stable).toMatchObject({ previousVersion: '0.2.1', newVersion: '0.2.2', releaseNote: '### Added\n- **Silent** updates' });
    setLastSeenAppVersion(stable!.newVersion);
    expect(getLastSeenAppVersion()).toBe('0.2.2');
  });
  it.each(['DEBUG_VERSION', '0.3.0-ci.123', ''])('refuses direct storage writes of %j from any caller', version => {
    setLastSeenAppVersion('0.2.1');
    setLastSeenAppVersion(version);
    expect(getLastSeenAppVersion()).toBe('0.2.1');
  });
  it('keeps first install silent after a debug launch and preserves unattended upgrade notes', () => {
    setLastSeenAppVersion('DEBUG_VERSION');
    expect(getLastSeenAppVersion()).toBeNull();
    expect(resolveUpdateCompletion('0.2.2', getLastSeenAppVersion(), null, changelog, false)).toBeNull();
    setLastSeenAppVersion('0.2.1'); saveUpdateCompleteInfo(info);
    expect(resolveUpdateCompletion('0.2.2', getLastSeenAppVersion(), peekUpdateCompleteInfo(), changelog, true)).toBeNull();
    expect(getLastSeenAppVersion()).toBe('0.2.1'); expect(peekUpdateCompleteInfo()).toEqual(info);
    expect(resolveUpdateCompletion('0.2.2', getLastSeenAppVersion(), peekUpdateCompleteInfo(), changelog, false)?.releaseNote).toContain('Silent');
  });
  it('extracts only the matching version with BOM, CRLF and v prefix support', () => {
    expect(extractChangelogForVersion(changelog, '0.2.2')).toBe('### Added\n- **Silent** updates');
    expect(extractChangelogForVersion(changelog, 'v0.2.1')).toBe('- old');
    expect(extractChangelogForVersion(changelog, '0.3.0')).toBe('');
  });
  it('covers internal update, installer upgrade, first install, downgrade and version-check mismatch', () => {
    expect(resolveUpdateCompletion('0.2.2', '0.2.1', info, changelog, false)?.releaseNote).toContain('Silent');
    expect(resolveUpdateCompletion('0.2.2', '0.2.1', null, changelog, false)).toMatchObject({ previousVersion: '0.2.1', newVersion: '0.2.2' });
    expect(resolveUpdateCompletion('0.2.2', null, null, changelog, false)).toBeNull();
    expect(resolveUpdateCompletion('0.2.2', '0.2.2', null, changelog, false)).toBeNull();
    expect(resolveUpdateCompletion('0.2.1', '0.2.2', null, changelog, false)).toBeNull();
    expect(resolveUpdateCompletion('0.2.1', '0.2.1', { ...info, requireVersionCheck: true }, changelog, false)).toBeNull();
  });
  it('peeks without consuming and preserves both keys on unattended autostart', () => {
    saveUpdateCompleteInfo(info); setLastSeenAppVersion('0.2.1');
    expect(peekUpdateCompleteInfo()).toEqual(info);
    expect(resolveUpdateCompletion('0.2.2', getLastSeenAppVersion(), peekUpdateCompleteInfo(), changelog, true)).toBeNull();
    expect(peekUpdateCompleteInfo()).toEqual(info); expect(getLastSeenAppVersion()).toBe('0.2.1');
    expect(consumeUpdateCompleteInfo()).toEqual(info); expect(peekUpdateCompleteInfo()).toBeNull();
    saveUpdateCompleteInfo(info); clearUpdateCompleteInfo(); expect(peekUpdateCompleteInfo()).toBeNull();
  });
});

describe('installUpdate concurrency', () => {
  beforeEach(() => {
    openPathMock.mockReset();
    invokeMock.mockReset();
    relaunchMock.mockReset();
    invokeMock.mockResolvedValue(undefined);
  });

  it('returns the same in-flight install result to duplicate callers instead of false', async () => {
    let resolveOpen: (() => void) | undefined;
    openPathMock.mockImplementation(
      () => new Promise<void>((resolve) => { resolveOpen = resolve; }),
    );

    const options = {
      zipPath: 'C:\\tmp\\MaaPetit-Setup.exe',
      targetDir: 'C:\\MaaPetit',
      newVersion: '0.2.3',
    };
    const first = installUpdate(options);
    const second = installUpdate(options);

    // Let both callers reach the shared in-flight promise, then finish the installer.
    await vi.waitFor(() => expect(openPathMock).toHaveBeenCalledTimes(1));
    resolveOpen?.();
    await expect(Promise.all([first, second])).resolves.toEqual([true, true]);
  });

  it('does not bypass a rejected update restart with an unguarded relaunch', async () => {
    invokeMock.mockRejectedValueOnce(new Error('Task is still running'));

    await expect(restartApp({ afterUpdate: true })).rejects.toThrow('Task is still running');

    expect(invokeMock).toHaveBeenLastCalledWith('restart_app', { afterUpdate: true });
    expect(relaunchMock).not.toHaveBeenCalled();
  });
});
