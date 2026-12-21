type SettingsNavGroup = 'basic' | 'game' | 'connect' | 'system' | 'support';
export interface TocItem {
  id: string;
  labelKey: string;
  group: SettingsNavGroup;
}
const pages: TocItem[] = [
  { id: 'appearance', group: 'basic', labelKey: 'settings.nav.appearance' },
  { id: 'startup', group: 'basic', labelKey: 'settings.nav.startup' },
  { id: 'overlays', group: 'basic', labelKey: 'settings.nav.overlays' },
  { id: 'game-engine', group: 'game', labelKey: 'settings.nav.gameEngine' },
  { id: 'runtime-hotkeys', group: 'game', labelKey: 'settings.nav.runtimeHotkeys' },
  { id: 'notification', group: 'connect', labelKey: 'settings.nav.notification' },
  { id: 'remote', group: 'connect', labelKey: 'settings.nav.remote' },
  { id: 'data-privacy', group: 'system', labelKey: 'settings.nav.dataPrivacy' },
  { id: 'update', group: 'system', labelKey: 'settings.nav.updateAndNetwork' },
  { id: 'debug', group: 'system', labelKey: 'settings.nav.debug' },
  { id: 'feedback', group: 'support', labelKey: 'feedback.title' },
  { id: 'about', group: 'support', labelKey: 'about.title' },
];
/**
 * `hostOverlays`: the host draws an overlay the WebUI can set up too (the UID cover, on a
 * Windows host), so the Overlays page shows in the WebUI, the desktop-only ones veiled.
 */
export function settingsPages(desktop: boolean, updates: boolean, hostOverlays = false) {
  return pages.filter(({ id }) => (desktop || hostOverlays || id !== 'overlays') && (updates || id !== 'update'));
}
type Target = { section: string; anchor?: string };
const legacy = new Map<string, Target>([
  ['general', { section: 'startup' }],
  ['aggregator', { section: 'startup', anchor: 'card-aggregator-source' }],
  ['task-settings', { section: 'runtime-hotkeys' }],
  ['hotkeys', { section: 'runtime-hotkeys', anchor: 'card-hotkeys' }],
  ['webserver', { section: 'remote' }],
  ['ai-assistant', { section: 'remote', anchor: 'card-ai-assistant' }],
]);
export function resolveSettingsTarget(raw: string): Target {
  const [id, anchor] = raw.split('#');
  const target = legacy.get(id) ?? { section: id };
  if (!anchor) return target;
  const card = anchor === 'aggregator' ? 'aggregator-source' : anchor;
  return { section: target.section, anchor: card.startsWith('card-') ? card : 'card-' + card };
}
