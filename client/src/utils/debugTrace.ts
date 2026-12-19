import { EXPLORATION_INSTANCE_ID, explorationFeatures } from '@/types/exploration';

export interface TraceEvent {
  cursor: number;
  at: number;
  instance?: string;
  source?: string;
  action?: string;
  node?: string;
  name?: string;
  entry?: string;
  message?: string;
  error?: string;
  phase_label?: string;
  phase?: string;
  outcome?: string;
  task_id?: number;
  kind?: string;
  pid?: number;
  seq?: number;
  level?: string;
  truncated?: boolean;
  detail?: boolean | string;
  [key: string]: unknown;
}

// Link later node callbacks to the task entry, scoped to the same instance.
export function traceNames(data: TraceEvent[], labels: Record<string, string>, zh: boolean, archived = false) {
  const key = (e: TraceEvent) => 'task:' + e.instance + ':' + e.task_id;
  const entries = new Map<string, string>();
  for (const e of data) {
    if (e.task_id != null && e.entry && labels['entry:' + e.entry]) entries.set(key(e), labels['entry:' + e.entry]);
  }
  function feature(e: TraceEvent) {
    const node = traceNode(e);
    if (e.instance === EXPLORATION_INSTANCE_ID) {
      const action = explorationFeatures.find(f => node.includes(f.key) || e.action?.includes(f.key));
      const group = zh ? '常驻辅助' : 'Assist';
      return action ? group + ' · ' + (zh ? action.label : action.key) : group;
    }
    return (!archived && labels[key(e)]) || entries.get(key(e)) ||
      labels['entry:' + e.entry] || labels['entry:' + node] ||
      (!archived && e.task_id != null && labels['id:' + e.task_id]) ||
      (e.fishing && typeof e.fishing === 'object' && Object.keys(e.fishing).length ? (zh ? '钓鱼' : 'Fishing') : '');
  }
  const latest = new Map<string,string>();
  for (const e of data) {
    if (!e.instance) continue;
    const name = feature(e);
    if (name || !latest.has(e.instance)) latest.set(e.instance, name || labels['instance:' + e.instance] ||
      traceNode(e) || (zh ? '未识别任务' : 'Unknown task'));
  }
  const title = (e: TraceEvent) => feature(e) || labels['instance:' + e.instance] || traceNode(e) || e.source || 'HUD';
  return { latest, title };
}

export interface TracePage {
  cursor: number;
  missing: number;
  events: TraceEvent[];
  oldest?: number;
  bytes?: number;
}

export function traceNode(e: TraceEvent) {
  return e.node || e.name || e.entry || e.action || '';
}

export function traceLabel(e: TraceEvent) {
  return [traceNode(e), e.message || e.phase_label || e.phase, e.outcome,
    typeof e.detail === 'string' && e.detail, e.error].filter(Boolean).join(' · ');
}

export function severity(e: TraceEvent) {
  if (e.outcome === 'stopped') return 'stop';
  if (e.message === 'Tasker.Task.Failed' || e.level === 'error' ||
      ['failed', 'exception', 'timeout', 'network_failed'].includes(e.outcome ?? '')) return 'error';
  if (e.level === 'warning' || e.message?.endsWith('.Failed') || e.truncated) return 'warn';
  if (e.message?.endsWith('.Succeeded') || e.outcome === 'completed' || e.level === 'success') return 'ok';
  return 'info';
}

export function sameRun(a: TraceEvent, b: TraceEvent) {
  return a.instance === b.instance && a.task_id != null && a.task_id === b.task_id;
}

// A successful action cannot stand in for a successful recognition of the same node.
export function baseline(events: TraceEvent[], current: TraceEvent) {
  const node = traceNode(current);
  if (!node) return;
  return [...events].reverse().find(e => e.cursor < current.cursor && e.instance === current.instance &&
    traceNode(e) === node && e.source === current.source && e.kind === current.kind &&
    e.action === current.action && severity(e) === 'ok' &&
    (e.source !== 'Maa' || e.message?.split('.').slice(0,-1).join('.') ===
      current.message?.split('.').slice(0,-1).join('.')));
}

export function sequenceLoss(events: TraceEvent[], last: Map<number, number>) {
  let gaps = 0;
  for (const {pid, seq} of events) {
    if (pid == null || seq == null) continue;
    const prev = last.get(pid);
    if (prev !== undefined && seq > prev + 1) gaps += seq - prev - 1;
    if (prev === undefined || seq > prev) last.set(pid, seq);
  }
  return gaps;
}

// Deliberately omit free text, paths, OCR and identity data from portable reports.
export function safeReport(events: TraceEvent[], missing: number) {
  const keys = ['cursor','at','task_id','node_id','action_id','reco_id','duration','elapsed_ms',
    'cost','threshold','score','seq','truncated'];
  return JSON.stringify({ missing, events: events.map(e => ({
    ...Object.fromEntries(keys.filter(k => typeof e[k] === 'number' || typeof e[k] === 'boolean')
      .map(k => [k, e[k]])),
    source: ['Core','Agent','Maa','ui'].includes(String(e.source)) ? e.source : 'HUD',
    level: severity(e),
    callback: e.source === 'Maa' && /^(Tasker|Node|Controller|Resource)\.[A-Za-z.]+$/.test(e.message ?? '')
      ? e.message : undefined,
    node: /^MaaPetit_[A-Za-z_]+$/.test(traceNode(e)) ? traceNode(e) : undefined,
  })) }, null, 2);
}

export const TRACE_CAP = 2048;

export function mergePage(old: TraceEvent[], page: TracePage) {
  const oldest = page.oldest ?? 0;
  let start = Math.max(0, old.length + page.events.length - TRACE_CAP);
  while (start < old.length && old[start].cursor < oldest) start++;
  return old.slice(start).concat(page.events);
}

const stages: Record<string, string> = {
  'Tasker.Task': '任务', 'Node.Recognition': '识别', 'Node.Action': '动作',
  'Node.NextList': '后继节点', 'Node.PipelineNode': '流程节点',
};
const results: Record<string, string> = {
  Starting: '开始', Succeeded: '成功', Failed: '失败', completed: '已完成',
  stopped: '已停止', failed: '失败', exception: '发生异常', timeout: '超时',
};
export function describeEvent(e: TraceEvent, zh: boolean) {
  if (zh && e.source === 'Maa' && e.message) {
    if (e.message === 'Node.Recognition.Failed') return '识别未命中';
    const pos = e.message.lastIndexOf('.');
    const stage = stages[e.message.slice(0, pos)];
    const result = results[e.message.slice(pos + 1)];
    if (stage && result) return stage + result;
  }
  return e.message || [e.phase_label || e.phase, zh && e.outcome ? results[e.outcome] || e.outcome : e.outcome]
    .filter(Boolean).join(' · ') || traceNode(e) || '—';
}

export function metrics(e: TraceEvent, zh: boolean) {
  const fields = [
    ['elapsed_ms', '耗时', 'ms'], ['score', '得分', ''], ['threshold', '阈值', ''],
    ['duration', '持续时间', ''], ['cost', '开销', ''], ['code', '错误码', ''],
    ['node_id', '节点', ''], ['action_id', '动作', ''], ['reco_id', '识别', ''],
    ['seq', '序号', ''], ['pid', '进程', ''],
  ];
  return fields.filter(([key]) => typeof e[key] === 'number')
    .map(([key, title, unit]) => [zh ? title : key, String(e[key]) + unit]);
}
