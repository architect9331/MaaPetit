import { afterEach, describe, expect, it, vi } from 'vitest';

import { isLinux } from '@/utils/paths';

/**
 * 平台判断集中在 `@/utils/paths`，钓鱼悬浮窗的隐藏、同步与渲染都依赖它，
 * 因此这里锁定 Linux 的三种典型上报形态（platform / userAgent / 缺失 navigator）。
 */
describe('isLinux', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('navigator.platform 报告 Linux 时返回 true', () => {
    vi.stubGlobal('navigator', { platform: 'Linux x86_64', userAgent: 'Mozilla/5.0' });
    expect(isLinux()).toBe(true);
  });

  it('仅 userAgent 报告 Linux（platform 为空）时返回 true', () => {
    vi.stubGlobal('navigator', {
      platform: '',
      userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36',
    });
    expect(isLinux()).toBe(true);
  });

  it('Windows 与 macOS 返回 false', () => {
    vi.stubGlobal('navigator', {
      platform: 'Win32',
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
    });
    expect(isLinux()).toBe(false);

    vi.stubGlobal('navigator', {
      platform: 'MacIntel',
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
    });
    expect(isLinux()).toBe(false);
  });

  it('navigator 不存在时返回 false', () => {
    vi.stubGlobal('navigator', undefined);
    expect(isLinux()).toBe(false);
  });
});
