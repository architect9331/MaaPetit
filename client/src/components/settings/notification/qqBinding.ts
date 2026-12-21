import { command } from '@/services/hostClient';
import { useAppStore } from '@/stores/appStore';
import type { QqBotNotificationConfig } from '@/types/config';
import { hasLockedSecrets } from '@/utils/lockedSecrets';
import { sanitizeNotificationText } from '@/utils/notificationText';

type Start = { sessionId: string; qrImage: string; qrUrl: string };
type Reply = {
  state: string;
  message?: string | null;
  appId?: string;
  appSecret?: string;
  userOpenid?: string;
};

export type BindingView = {
  id: string;
  phase: 'waiting' | 'scanned' | 'expired' | 'error' | 'changed';
  qrImage: string;
  qrUrl: string;
  message?: string;
};

// Web errors can contain an entire proxy response. Only the status is safe to display.
function bindingMessage(error: unknown) {
  if (error instanceof Error && 'status' in error && typeof error.status === 'number') {
    return 'HTTP ' + error.status;
  }
  if (error instanceof SyntaxError) return undefined;
  const text = error instanceof Error ? error.message : error;
  if (typeof text !== 'string') return undefined;
  return sanitizeNotificationText(text, 160) || undefined;
}

export function createQqBinding(show: (view?: BindingView) => void, collapse: (id: string) => void) {
  let active: { id: string; dispose?: () => void } | undefined;

  function stop(id?: string) {
    if (!active || (id !== undefined && active.id !== id)) return;
    active.dispose?.();
    active = undefined;
    show();
  }

  async function start(draft: QqBotNotificationConfig) {
    stop();
    const { id } = draft;
    const index = useAppStore.getState().externalNotification.configs.indexOf(draft);
    function currentDraft() {
      const { externalNotification: { configs }, lockedSecrets } = useAppStore.getState();
      const card = configs[index];
      if (!id || card?.type !== 'qqBot' || card.id !== id || hasLockedSecrets(lockedSecrets)
        || configs.filter(c => c.id === id).length !== 1) return;
      return card;
    }
    if (currentDraft() !== draft) return;

    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = useAppStore.subscribe(() => {
      const card = currentDraft();
      if (active !== session || card === draft) return;
      // Give feedback for edits without authorizing a replacement draft to claim credentials.
      if (card && (card.format !== draft.format || card.enabled !== draft.enabled)) {
        finish('changed');
      } else {
        stop(id);
      }
    });
    const session = { id, dispose() { clearTimeout(timer); unsubscribe(); } };
    active = session;
    const current = () => active === session && currentDraft() === draft;
    function finish(phase: 'error' | 'expired' | 'changed', message?: string) {
      if (active !== session) return;
      session.dispose();
      // Only keep the visible card ID. Even restoring the original object cannot revive a poll.
      active = { id };
      show({ id, phase, message, qrImage: '', qrUrl: '' });
    }
    let task: Start;
    try {
      task = await command<Start>('qq_bind_start', '/notifications/qq/start');
    } catch (error) {
      finish('error', bindingMessage(error));
      return;
    }
    if (!current()) return;
    const qr = { id, qrImage: task.qrImage, qrUrl: task.qrUrl };
    show({ ...qr, phase: 'waiting' });
    let failures = 0;
    async function poll() {
      if (!current()) return;
      let reply: Reply;
      try {
        reply = await command<Reply>('qq_bind_poll', '/notifications/qq/poll', { sessionId: task.sessionId });
      } catch (error) {
        if (!current()) return;
        if (++failures >= 3) finish('error', bindingMessage(error));
        else timer = setTimeout(poll, 2500);
        return;
      }
      if (!current()) return;
      failures = 0;
      const { state, appId, appSecret, userOpenid } = reply;
      if (state === 'bound' && appId && appSecret && userOpenid) {
        stop(id);
        useAppStore.getState().updateExternalNotificationConfig(id, { ...draft, appId, appSecret, userOpenid });
        collapse(id);
      } else if (state === 'waiting' || state === 'scanned') {
        show({ ...qr, phase: state });
        timer = setTimeout(poll, 2500);
      } else {
        finish(state === 'expired' ? 'expired' : 'error', bindingMessage(reply.message));
      }
    }
    timer = setTimeout(poll, 2500);
  }
  return { start, stop };
}
