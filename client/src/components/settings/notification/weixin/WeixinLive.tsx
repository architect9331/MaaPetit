import { useEffect, useRef, useState } from 'react';
import { Check, Copy, ChevronDown, ChevronUp, LoaderCircle, QrCode, Send } from 'lucide-react';
import { ChannelAutomatic } from '../ChannelAutomatic';
import { invoke } from '@tauri-apps/api/core';
import { confirmWeixin, currentWeixin, handleWeixinResult, restoreWeixinSession, saveWeixinAutomatic, unlinkWeixin, useWeixinSession } from '@/utils/weixinSession';
import type { ChannelDeliveryResult } from '@/stores/types';

const stages = {
  idle: '未绑定', starting: '正在获取二维码', wait: '请使用本人微信扫码',
  scaned: '已扫码，请在手机确认', pin: '请填写手机显示的 PIN',
  context: '请在微信中向刚绑定的机器人单独发送下方完整校验码',
  verify: '校验短语和双方标识匹配，请再次确认聊天对象',
};
type Step = keyof typeof stages;
type Poll = { stage: Step; challenge?: string; note?: string };
const button = 'mp-btn mp-btn-sm';
const primary = button + ' mp-btn-primary';
const input = 'w-full rounded-lg border border-border-strong bg-bg-elevated p-2 text-sm';
const clear = (id: string) => invoke('wx_clear', { id });

export function VerificationCode({ code }: { code: string }) {
  const [feedback, setFeedback] = useState('');
  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setFeedback('已复制，请在本人单聊中粘贴发送。');
    } catch {
      setFeedback('复制失败，请选中校验码后按 Ctrl+C。');
    }
  }
  return (
    <div className="space-y-2 text-center">
      <div className="flex flex-wrap items-center justify-center gap-2">
        <code className="select-all break-all rounded-lg border border-border-strong bg-bg-elevated px-3 py-2 font-mono text-base">{code}</code>
        <button type="button" className={primary} onClick={copy}><Copy size={14} />复制校验码</button>
      </div>
      <p role="status" className="text-xs text-text-secondary">{feedback}</p>
    </div>
  );
}

export function WeixinLive({ onClose }: { onClose: () => void }) {
  const [editing, setEditing] = useState(false);
  const { id, error, busy, automatic } = useWeixinSession();
  const [removing, setRemoving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [feedback, setFeedback] = useState('');
  async function test() {
    setTesting(true);
    setFeedback('');
    const unknown = '结果未知，请先检查手机，避免重复发送。';
    try {
      const result = await invoke<ChannelDeliveryResult>('test_external_notification_v2', {
        config: currentWeixin(), locale: 'zh-CN',
      });
      handleWeixinResult(result);
      setFeedback(result.safeErrorCode === 'weixin_candidate'
        ? '微信接口已返回成功，请在手机上确认是否收到测试消息。'
        : result.error ?? unknown);
    } catch {
      setFeedback(unknown);
    } finally {
      setTesting(false);
    }
  }
  const disabled = testing || busy;
  const expanded = !id || editing;
  const Chevron = expanded ? ChevronUp : ChevronDown;
  return (
    <article className="mp-card">
      <div className="flex flex-wrap items-center justify-between gap-4 px-4 py-3">
        <div className="flex min-w-0 flex-1 basis-48 items-center gap-3">
          <span className={'h-2 w-2 shrink-0 rounded-full ' + (id ? 'bg-success' : 'bg-warning')} />
          <div className="flex min-w-0 flex-col gap-0.5">
            <div className="flex items-center gap-2">
              <span className="truncate text-sm font-semibold text-text-primary">微信 ClawBot</span>
              <span className={'mp-pill ' + (id ? 'mp-pill-ok' : 'mp-pill-warn')}>
                {error ? '恢复异常' : id ? '已绑定' : '未绑定'}
              </span>
            </div>
            <span className="truncate text-xs text-text-muted">
              {id ? '本人单聊 · 本机直连' : error ? '微信通知已暂停' : '扫码验证本人单聊，确认后保存到系统凭据库'}
            </span>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {id && <>
            <ChannelAutomatic channel="微信 ClawBot" value={automatic} disabled={disabled} onChange={saveWeixinAutomatic} />
            <button type="button" className={button} disabled={disabled} onClick={test}>
              {testing ? <LoaderCircle className="animate-spin" size={14} /> : <Send size={14} />}
              <span>{testing ? '发送中…' : '发送测试'}</span>
            </button>
          </>}
          {expanded && (id || error) && !removing && (
            <button type="button" className={button + ' mp-btn-ghost text-error'} disabled={disabled}
              onClick={() => setRemoving(true)}>解除本地绑定</button>
          )}
          {id ? (
            <button type="button" className={button + ' mp-btn-ghost'} aria-expanded={expanded}
              onClick={() => { setEditing(!editing); setRemoving(false); }}>
              <span>{expanded ? '收起' : '展开编辑'}</span><Chevron className="h-3.5 w-3.5" />
            </button>
          ) : !error && (
            <button type="button" className={button + ' mp-btn-ghost'} disabled={busy} onClick={onClose}>收起<ChevronUp size={14} /></button>
          )}
        </div>
      </div>
      {id && feedback && <p role="status" className="px-4 pb-3 text-xs text-text-secondary">{feedback}</p>}
      {expanded && <div className="space-y-3 border-t border-border bg-bg-canvas p-4 text-sm text-text-primary">
        {error && <div className="space-y-2">
          <p role="alert">{error}</p>
          <button type="button" className={primary} disabled={busy} onClick={() => { setRemoving(false); void restoreWeixinSession(); }}>重新读取</button>
        </div>}
        {id && !removing && <p className="text-xs text-text-muted">绑定保存在系统凭据库。微信授权失效后，请解除绑定并重新扫码。</p>}
        {removing && <div className="flex flex-wrap items-center gap-2">
          <p className="flex-1 text-xs text-text-secondary">删除本机凭据和渠道开关后需重新扫码。微信端授权需另行撤销。</p>
          <button type="button" className={button} disabled={disabled} onClick={() => setRemoving(false)}>取消</button>
          <button type="button" className={button + ' text-error'} disabled={disabled} onClick={async () => {
            setRemoving(false);
            setFeedback('');
            setEditing(false);
            if (await unlinkWeixin()) onClose();
          }}>确认删除</button>
        </div>}
        {!id && !error && <BindingSteps saving={busy} />}
      </div>}
    </article>
  );
}

function BindingSteps({ saving }: { saving: boolean }) {
  const [stage, setStage] = useState<Step>('idle');
  const [consent, setConsent] = useState(false);
  const [image, setImage] = useState('');
  const [pin, setPin] = useState('');
  const [challenge, setChallenge] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const id = useRef('');
  const generation = useRef(0);
  const panel = useRef<HTMLDivElement>(null);
  const binding = stage !== 'idle';

  function stop(reason = '') {
    generation.current++;
    const old = id.current;
    id.current = '';
    setStage('idle');
    setConsent(false);
    setPin('');
    setImage('');
    setChallenge('');
    setBusy(false);
    setMessage(reason);
    if (old) void clear(old).catch(() => setMessage('清理未确认，请退出程序清空本机会话。'));
  }

  useEffect(() => () => {
    generation.current++;
    if (id.current && id.current !== currentWeixin()?.id) void clear(id.current).catch(() => {});
  }, []);
  useEffect(() => {
    if (!binding) return;
    const timer = setTimeout(() => stop('绑定已超时。'), 300000);
    return () => clearTimeout(timer);
  }, [binding]);
  useEffect(() => { panel.current?.scrollIntoView({ block: 'nearest' }); }, [stage]);

  async function run(action: 'start' | 'pin') {
    if (busy) return;
    const seq = ++generation.current;
    setBusy(true);
    setMessage('');
    try {
      if (action === 'start') {
        setStage('starting');
        const start = await invoke<{ id: string; image: string }>('wx_start');
        if (generation.current !== seq) { await clear(start.id); return; }
        id.current = start.id;
        setImage(start.image);
        setStage('wait');
      }
      let code = action === 'pin' ? pin : null;
      setPin('');
      while (generation.current === seq) {
        const next = await invoke<Poll>('wx_poll', { id: id.current, pin: code });
        code = null;
        if (generation.current !== seq) return;
        setStage(next.stage);
        if (next.stage !== 'wait' && next.stage !== 'scaned') setImage('');
        setChallenge(next.challenge ?? '');
        setMessage(next.note ?? '');
        if (next.stage === 'pin' || next.stage === 'verify') return;
        await new Promise(resolve => setTimeout(resolve, 1500));
      }
    } catch (e) {
      if (generation.current !== seq) return;
      stop(typeof e === 'string' && !/[a-z]{3,}:\/\//i.test(e) ? e : '微信验证中断。');
    } finally {
      if (generation.current === seq) setBusy(false);
    }
  }

  const step = stage === 'verify' ? 2 : stage === 'context' ? 1 : 0;
  return (
    <div ref={panel} className="space-y-4">
      <ol aria-label="绑定进度" className="flex flex-wrap gap-2">
        {['微信扫码', '发送校验码', '确认单聊'].map((label, i) => (
          <li key={label} aria-current={step === i ? 'step' : undefined}
            className={'flex flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-2 py-2 text-xs ' +
              (step === i ? 'bg-accent/10 font-semibold text-accent' : 'bg-bg-elevated text-text-secondary')}>
            {step > i ? <Check size={14} /> : i + 1}{label}
          </li>
        ))}
      </ol>
      {binding && <p role="status" className="text-center font-medium">{stages[stage]}</p>}
      {message && <p role="status" className="rounded-lg bg-bg-elevated px-3 py-2 text-xs leading-5 text-text-secondary">{message}</p>}
      {stage === 'idle' && <>
        <p className="text-xs leading-5 text-text-secondary">扫码可能影响已有连接。验证期间会临时接收消息以核对校验码，不保存消息正文。</p>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={consent}
            onChange={e => setConsent(e.target.checked)} />同意临时接收消息并在验证后保存本机绑定</label>
          <button type="button" className={primary} disabled={!consent || busy} onClick={() => run('start')}>
            <QrCode size={15} />扫码绑定微信</button>
        </div>
      </>}
      {image && <img src={image} className="mx-auto h-56 w-56 max-w-full rounded-lg bg-white object-contain p-1" alt="微信绑定二维码，请勿分享" />}
      {stage === 'pin' && <div className="mx-auto flex max-w-sm items-center gap-2">
        <input aria-label="微信 PIN" className={input} type="password" autoComplete="off" inputMode="numeric"
          value={pin} maxLength={12} onChange={e => setPin(e.target.value.replace(/\D/g, ''))} />
        <button type="button" className={primary} disabled={!pin || busy} onClick={() => run('pin')}>确认 PIN</button>
      </div>}
      {challenge && <VerificationCode key={challenge} code={challenge} />}
      {stage === 'verify' && (
        <div className="flex justify-center">
          <button type="button" className={primary} disabled={saving || busy} onClick={() => confirmWeixin(id.current)}>
            确认由我在本人单聊中发送
          </button>
        </div>
      )}
      {binding && <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border-strong pt-3">
        <p className="text-xs text-text-secondary">请在 5 分钟内完成。收起面板将取消未确认的绑定。</p>
        <button type="button" className={button} disabled={saving} onClick={() => stop()}>取消绑定</button>
      </div>}
    </div>
  );
}
