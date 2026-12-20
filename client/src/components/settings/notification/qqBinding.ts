import { command } from '@/services/hostClient';
import { useAppStore } from '@/stores/appStore';
import type { QqBotNotificationConfig } from '@/types/config';
import { hasLockedSecrets } from '@/utils/lockedSecrets';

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
  phase: 'waiting' | 'scanned' | 'expired' | 'error';
  qrImage: string;
  qrUrl: string;
  message?: string;
};

export function createQqBinding(show: (view?: BindingView) => void, collapse: (id: string) => void) {
  let active: { id: string; dispose: () => void } | undefined;

  function stop(id?: string) {
    if (!active || (id !== undefined && active.id !== id)) return;
    active.dispose();
    active = undefined;
    show();
  }

  async function start(draft: QqBotNotificationConfig) {
    stop();
    const { id } = draft;
    const index = useAppStore.getState().externalNotification.configs.indexOf(draft);
    function valid() {
      const { externalNotification: { configs }, lockedSecrets } = useAppStore.getState();
      return !!id && configs[index] === draft && configs.filter(c => c.id === id).length === 1
        && !hasLockedSecrets(lockedSecrets);
    }
    if (!valid()) return;

    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = useAppStore.subscribe(() => { if (!valid()) stop(id); });
    const session = { id, dispose() { clearTimeout(timer); unsubscribe(); } };
    active = session;
    const current = () => active === session && valid();
    const finish = (phase: 'error' | 'expired', message?: string) => {
      if (!current()) return;
      session.dispose();
      show({ id, phase, message, qrImage: '', qrUrl: '' });
    };
    let task: Start;
    try {
      task = await command<Start>('qq_bind_start', '/notifications/qq/start');
    } catch {
      finish('error');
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
      } catch {
        if (!current()) return;
        if (++failures >= 3) finish('error');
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
        show({ ...qr, phase: state, message: reply.message ?? undefined });
        timer = setTimeout(poll, 2500);
      } else {
        finish(state === 'expired' ? 'expired' : 'error', reply.message ?? undefined);
      }
    }
    timer = setTimeout(poll, 2500);
  }
  return { start, stop };
}
