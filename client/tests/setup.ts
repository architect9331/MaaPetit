import { afterEach } from 'vitest';
import { setLanguage } from '@/i18n';

// One real i18n instance. en-US matches fallbackLng and does not follow the host locale.
// A test that covers another language calls setLanguage itself.
setLanguage('en-US');

// Node has Web Locks, a page opened over plain http has none. Without them a change is saved at once;
// a test about pages that take turns puts tests/stubs/webLocks.ts in their place.
Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true });

afterEach(() => {
  setLanguage('en-US');
});
