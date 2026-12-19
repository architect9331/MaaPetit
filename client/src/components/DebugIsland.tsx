import { useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEventHandler, type RefObject } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Download, Activity, ClipboardCopy, Search, Trash2, ChevronDown, Lock, Unlock } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { DebugMenu } from './DebugMenu';
import { debugModes, isDebugMode, type DebugMode } from '@/types/config';
import { traceNames, baseline, describeEvent, metrics, mergePage, TRACE_CAP, safeReport, sameRun, sequenceLoss, severity, traceLabel, traceNode, type TraceEvent, type TracePage } from '@/utils/debugTrace';
import { islandGlass } from '@/utils/islandGlass';
import { makeDebugIslandTr, type DebugIslandTr } from '@/utils/debugIslandText';
import './DebugIsland.css';
import { useIslandMotion } from '@/hooks/useIslandMotion';

interface Props {
  rootRef: RefObject<HTMLDivElement | null>;
  headerRef: RefObject<HTMLDivElement | null>;
  style: CSSProperties;
  theme?: string;
  position: string;
  opacity: number;
  mode: DebugMode;
  changeMode: (mode: DebugMode) => void;
  labels: Record<string,string>;
  locked: boolean;
  hover: boolean;
  drag: MouseEventHandler;
  lock: MouseEventHandler;
  collapse: () => void;
  maxLines: number;
  detail: boolean;
  toggleDetail: MouseEventHandler;
}

const time = (at: number) => new Date(at).toTimeString().slice(0,8) + '.' + String(at % 1000).padStart(3,'0');
function EventDetail({ event, zh, tr, title, comparison = false }: {title: string; event: TraceEvent; zh: boolean; tr: DebugIslandTr; comparison?: boolean}) {
  const m = metrics(event, zh);
  const note = event.error || (typeof event.detail === 'string' && event.detail);
  return <article>
    <div className="di-line di-meta">
      <span>{comparison ? tr('同节点上次成功', 'Last success') : '#' + event.cursor}</span>
      <time>{time(event.at)}</time>
      {event.truncated && <span className="warn">{tr('已截断', 'Truncated')}</span>}
    </div>
    <strong className={severity(event)}>{describeEvent(event,zh)}</strong>
    {note && <p>{note}</p>}
    <div className="di-path">{[title, event.instance, event.task_id != null && '#' + event.task_id, traceNode(event)].filter(Boolean).join('  /  ')}</div>
    {!!m.length && <div className="di-metrics">{m.map(([k,v]) => <span key={k}>{k} <b>{v}</b></span>)}</div>}
    <details><summary>{tr('原始字段', 'Raw fields')}</summary>
      <pre>{JSON.stringify(event,null,2)}</pre>
    </details>
  </article>;
}

export function DebugIsland(p: Props) {
  const { t, i18n } = useTranslation();
  const zh = i18n.language.startsWith('zh');
  const tr = makeDebugIslandTr(i18n.language);
  const [events, setEvents] = useState<TraceEvent[]>([]);
  const [snapshot, freeze] = useState<TraceEvent[]>();
  const [missing, setMissing] = useState(0);
  const [archives, setArchives] = useState<[number,string][]>([]);
  const [archive, setArchive] = useState('');
  const [archiveError, setArchiveError] = useState(false);
  const archiveRequest = useRef(0);
  const [bytes, setBytes] = useState(0);
  const [offline, setOffline] = useState(false);
  const [tab, setTab] = useState(0);
  const [instance, setInstance] = useState('');
  const [source, setSource] = useState('');
  const [query, setQuery] = useState('');
  const [onlyIssues, setIssues] = useState(false);
  const [selected, select] = useState<number>();
  const [dot, setDot] = useState(p.mode === 'hover');
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [exporting, setExporting] = useState(false);
  const [exportMessage, setExportMessage] = useState('');
  const [copied, copy] = useState('');
  const [limit, setLimit] = useState(p.maxLines);
  const lastActivity = useRef(Date.now());
  const scope = useRef(instance);
  scope.current = instance;
  const frozen = useRef(false);
  frozen.current = !!snapshot;

  useEffect(() => {
    let after = 0;
    let idlePolls = 0;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const seq = new Map<number, number>();
    async function poll() {
      let delay = 200;
      try {
        const page = await invoke<TracePage>('read_debug_trace', { after });
        if (disposed) return;
        setOffline(false);
        after = page.cursor;
        if (!page.events.length) {
          delay = Math.min(1200, 200 * ++idlePolls);
        } else {
          idlePolls = 0;
          setBytes(page.bytes ?? 0);
          if (seq.size > 128) seq.clear();
          const loss = page.missing + sequenceLoss(page.events, seq);
          if (loss) setMissing(n => n + loss);
          setEvents(old => mergePage(old, page));
          if (page.events.length === 256) delay = 10;
          const fail = [...page.events].reverse().find(e => (!scope.current || scope.current === e.instance)
            && severity(e) === 'error' && (e.message === 'Tasker.Task.Failed' || e.outcome));
          if (fail && !frozen.current) {
            setTab(1);
            lastActivity.current = Date.now();
            select(fail.cursor);
            setSource('');
            setQuery('');
            setIssues(false);
          }
        }
      } catch {
        if (!disposed) setOffline(true);
        delay = 1200;
      }
      if (!disposed) timer = setTimeout(poll, delay);
    }
    void poll();
    return () => { disposed = true; clearTimeout(timer); };
  }, []);

  useEffect(() => {
    setDot(p.mode === 'hover' && !p.rootRef.current?.matches(':hover'));
    lastActivity.current = Date.now();
    return () => clearTimeout(leaveTimer.current);
  }, [p.mode, p.rootRef, p.locked]);

  useEffect(() => {
    if (p.mode !== 'auto' || p.locked) return;
    const timer = setInterval(() => {
      if (Date.now() - lastActivity.current >= 15000 &&
          !p.rootRef.current?.matches(':hover, :has([role=listbox]), :has(:focus-visible)')) setDot(true);
    }, 500);
    return () => clearInterval(timer);
  }, [p.mode, p.locked, p.rootRef]);

  useEffect(() => {
    let closed = false;
    const refresh = async () => {
      try {
        const result = await invoke<{ items: [number,string][]; failed: boolean }>('debug_incidents',{id:null});
        if (closed) return;
        setArchiveError(result.failed);
        setArchives(result.items);
        if (archive && !result.items.some(([,key]) => key === archive)) {
          setArchive(''); freeze(undefined); select(undefined); setInstance(''); setTab(0);
        }
      } catch { if (!closed) setArchiveError(true); }
    };
    void refresh();
    const timer = setInterval(refresh, tab === 1 ? 5000 : 60000);
    return () => { closed = true; clearInterval(timer); };
  }, [tab, archive]);

  const data = snapshot ?? events;
  const names = useMemo(() => traceNames(data, p.labels, zh, !!archive), [data,p.labels,zh,archive]);
  const instances = new Map(names.latest);
  if (instance && !instances.has(instance)) instances.set(instance, p.labels['instance:' + instance] || tr('暂无事件','No events'));
  const scoped = useMemo(() => data.filter(e => !instance || e.instance === instance), [data,instance]);
  const latest = scoped[scoped.length-1];
  const failure = useMemo(() => {
    for (let i = scoped.length - 1; i >= 0; i--) {
      if (severity(scoped[i]) === 'error') return scoped[i];
    }
  }, [scoped]);
  const focus = scoped.find(e => e.cursor === selected) ?? (tab === 1 ? failure : undefined) ?? latest;
  const previous = focus && tab === 2 ? baseline(scoped, focus) : undefined;
  const anchor = !archive && tab === 1 ? failure ?? latest : undefined;
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return scoped.filter(e => {
      if (anchor && (e.at < anchor.at - 30000 || e.at > anchor.at + 10000 ||
        e.instance !== anchor.instance || (anchor.task_id != null && e.task_id != null && !sameRun(anchor,e)))) return false;
      if (source && (e.source || 'HUD') !== source) return false;
      if (!p.detail && e.detail === true && severity(e) === 'info') return false;
      if (onlyIssues && !['error','warn'].includes(severity(e))) return false;
      return !q || names.title(e).toLowerCase().includes(q) || time(e.at).includes(q) || describeEvent(e,zh).toLowerCase().includes(q) || JSON.stringify(e).toLowerCase().includes(q);
    });
  },[scoped,anchor,query,source,p.detail,onlyIssues,zh,names]);
  const shown = filtered.includes(focus!) ? focus : filtered[filtered.length-1];
  const earlier = shown && tab === 2 ? (shown === focus ? previous : baseline(scoped,shown)) : undefined;
  const first = filtered.find(e => ['warn','error'].includes(severity(e)));
  const recent = filtered.slice(-limit).reverse();
  const unread = snapshot ? (events[events.length-1]?.cursor ?? 0) - (snapshot[snapshot.length-1]?.cursor ?? 0) : 0;
  const reset = () => { select(undefined); setSource(''); setIssues(false); setQuery(''); setLimit(p.maxLines); };
  const resume = () => {
    archiveRequest.current++;
    if (archive) setInstance('');
    setArchive('');
    freeze(undefined); reset(); setTab(0);
  };
  const openArchive = async (id: string) => {
    if (!id) { resume(); setTab(1); return; }
    const ticket = ++archiveRequest.current;
    try {
      const captured = await invoke<TraceEvent[]>('debug_incidents', { id });
      if (ticket !== archiveRequest.current) return;
      reset(); setInstance(''); setArchive(id); freeze(captured); setTab(1);
    } catch { setArchiveError(true); }
  };
  const activate = () => { lastActivity.current = Date.now(); setDot(false); };
  const wantsDot = dot && !p.locked && (p.mode === 'auto' || p.mode === 'hover');
  const summary = p.mode === 'summary';
  const expanded = !summary && !wantsDot;
  const stage = useIslandMotion(p.rootRef, wantsDot ? 'dot' : summary ? 'summary' : 'card',
    p.position, 38, 476);
  const compact = stage === 'dot';
  const mini = stage === 'summary';
  const views = [tr('实时监控','Live'),tr('失败回放','Replay'),tr('对照排查','Compare')];
  const sources = ['Maa','HUD','Agent','Core','ui'];
  const counts = useMemo(() => {
    let errors = 0, warnings = 0;
    for (const e of scoped) {
      if (severity(e) === 'error') errors++;
      else if (severity(e) === 'warn') warnings++;
    }
    return { errors, warnings };
  }, [scoped]);
  const idle = t('debugOverlay.waitingTelemetry');
  const current = tab === 1 && failure ? failure : latest;
  const heading = current ? [...new Set([describeEvent(current,zh), current.error || traceNode(current)])].filter(Boolean).join(' · ') : idle;
  const footprint = bytes < 1048576 ? Math.ceil(bytes/1024) + ' KiB' : (bytes/1048576).toFixed(1) + ' MiB';
  const used = Math.min(1, Math.max(bytes / 2097152, events.length / TRACE_CAP));
  const theme = p.theme === 'system' ? (window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark') : p.theme ?? 'dark';
  const glass = islandGlass(theme, Math.max(.45,Math.min(.95,p.opacity)), !!(tab === 1 && failure));
  return <div ref={p.rootRef} data-theme={theme} className={'mp-di' + (compact ? ' mp-di-dot' : mini ? ' mp-di-mini' : '')}
    onMouseEnter={() => {
      clearTimeout(leaveTimer.current);
      if (p.hover || p.mode === 'hover') activate();
    }}
    onMouseLeave={() => {
      clearTimeout(leaveTimer.current);
      lastActivity.current = Date.now();
      if (p.mode === 'hover' && !p.locked) leaveTimer.current = setTimeout(() => setDot(true), 320);
    }}
    onMouseMove={() => { lastActivity.current = Date.now(); }}
    onKeyDown={() => { lastActivity.current = Date.now(); }}
    style={{ ...p.style, ...glass, width: compact ? 38 : mini ? 476 : tab === 2 ? 740 : 590 }}>
    <div data-island-header className="di-head" ref={p.headerRef} onMouseDown={p.drag}>
      {compact ? <button onClick={activate} title={heading} className={failure ? 'error' : 'ok'}>●</button> : <>
        <div data-island-row className="di-line di-top">
          <div className={'di-pulse ' + (offline || tab === 1 && failure ? 'error' : 'ok')}><Activity size={18}/></div>
          <div className="di-grow">
            <b className="di-clip">{current ? names.title(current) : t('debug.island')}</b>
            <div className="di-clip" title={heading}>{heading}</div>
          </div>
          <DebugMenu className="di-mode" label={t('debug.islandMode')} value={p.mode}
            options={debugModes.map(value => ({value,label:t(`debug.${value}`)}))}
            onChange={mode => { if (isDebugMode(mode)) p.changeMode(mode); }}/>
          <button onClick={p.lock} title={tr('切换穿透','Toggle click-through')}>{p.locked ? <Lock size={15}/> : <Unlock size={15}/>}</button>
          <button aria-expanded={expanded} onClick={p.collapse} title={summary ? t('debugOverlay.expand') : t('debugOverlay.collapse')}><ChevronDown className="island-chevron" size={16}/></button>
        </div>
        <div data-island-row className="di-line di-stats">
          <b className={offline ? 'error' : 'ok'}>{offline ? tr('连接中断','Disconnected') : snapshot && !tab ? tr('已冻结','Frozen') : views[tab]}</b>
          <time>{current && time(current.at)}</time>
          <span className="di-grow di-clip">{current && (current.source || 'HUD')} {current?.task_id != null && '#' + current.task_id}</span>
          {!!missing && <span className="warn">Δ {missing}</span>}
          <span>{tr('事件','Events')} {scoped.length}</span>
          <span className={counts.warnings ? 'warn' : ''}>{tr('警告','Warn')} {counts.warnings}</span>
          <span className={counts.errors ? 'error' : ''}>{tr('错误','Errors')} {counts.errors}</span>
        </div>
      </>}
    </div>
    {stage === 'card' && <div data-island-body inert={!expanded} className="di-body">
      <div className="di-line di-nav">
        <DebugMenu label={tr('调试视图','View')} value={String(tab)}
          options={views.map((label,i)=>({value:String(i),label}))}
          onChange={value => {
            const i = Number(value);
            if (i === tab) return;
            setTab(i);
            if(i===0) resume();
            else { freeze(data); if(i===1) reset(); }
          }}/>
        <span className="di-grow"/>
        <button onClick={p.toggleDetail} aria-pressed={p.detail}>{tr('明细','Detail')}</button>
        <button onClick={() => snapshot ? resume() : freeze(data)}>{archive ? tr('返回实时','Live') : snapshot ? tr('继续','Resume') + ' +' + unread : tr('冻结','Freeze')}</button>
      </div>
      <div className="di-line">
        <DebugMenu className="di-instance" label={tr('实例','Instance')} value={instance}
          options={[{value:'',label:tr('全部实例','All instances')}, ...Array.from(instances, ([value,label]) => ({
            value,label,note:[p.labels['instance:' + value],value].filter(x=>x && x!==label).join(' · ')
          }))]} onChange={value=>{setInstance(value);reset();}}/>
        <DebugMenu className="di-source" label={tr('来源','Source')} value={source}
          options={[{value:'',label:tr('来源','Source')}, ...sources.map((value,i)=>({
            value,label:value,note:[tr('任务引擎','Engine'),tr('实时状态','Telemetry'),tr('执行脚本','Agent runtime'),tr('核心服务','Core service'),tr('界面日志','UI log')][i]
          }))]} onChange={setSource}/>
        <label className="di-find di-grow"><Search size={14}/><input className="di-grow" placeholder={tr('任务编号、节点、时间、字段…','Task, node, time, field…')} value={query} onChange={e=>setQuery(e.target.value)}/></label>
        <button aria-pressed={onlyIssues} onClick={()=>setIssues(!onlyIssues)}>{tr('异常','Issues')}</button>
      </div>
      {archiveError && <div role="status" className="warn">{tr('错误存档读写异常，记录可能不完整','Archive unavailable or incomplete')}</div>}
      {tab===1 && <div className="di-line di-history">
        <DebugMenu className="di-grow" label={tr('错误存档','Error history')} value={archive}
          options={[{value:'',label:tr('当前会话','Current session') + ' · ' + archives.length + tr(' 份错误存档',' archives')},
            ...archives.map(([at,value])=>({value,label:new Date(at).toLocaleString(i18n.language) + ' · ' + time(at).slice(-3) + ' ms'}))]}
          onChange={value=>void openArchive(value)}/>
        <span>{tr('仅报错留档 · 24 小时后过期','Errors only · expires in 24h')}</span>
      </div>}
      {tab===1 && <div className="di-line">
        <span className="di-grow di-clip">{archive ? tr('已保存的故障上下文','Saved error context') : failure ? tr('最近错误前 30 秒 / 后 10 秒','Last error −30s / +10s') : tr('尚无错误 · 最近上下文','No errors · recent context')}</span>
        {first && <button onClick={()=>select(first.cursor)}>{tr('首个异常','First issue')}</button>}
        {failure && <button onClick={()=>{reset();select(failure.cursor);}}>{tr('定位错误','Last error')}</button>}
      </div>}
      <div className="di-list" key={tab}>
        {recent.map(e=><button key={e.cursor} aria-pressed={shown===e} onClick={()=>{freeze(data);select(e.cursor);}}>
          <time>{time(e.at)}</time>
          <span className={'di-origin ' + severity(e)}><span className="di-clip" title={names.title(e)}>{names.title(e)}<small>{e.source || 'HUD'} {e.task_id != null && '#'+e.task_id}</small></span></span>
          <span className="di-clip" title={traceLabel(e)}><b className={severity(e)}>{describeEvent(e,zh)}</b>
            <span className="di-note">{e.error || traceNode(e)}</span></span>
        </button>)}
        {!recent.length && <p>{data.length ? tr('没有匹配事件','No matching events') : idle}</p>}
        {filtered.length>limit && <button onClick={()=>setLimit(n=>n+100)}>{tr('更早事件','Earlier events')} ({filtered.length-limit})</button>}
      </div>
      {shown && <div className="di-panes">
        <EventDetail title={names.title(shown)} event={shown} zh={zh} tr={tr}/>
        {tab===2 && (earlier ? <EventDetail title={names.title(earlier)} event={earlier} zh={zh} tr={tr} comparison/> :
          <article className="di-empty">{tr('缓存内没有同实例、同节点的成功记录','No matching success in history')}</article>)}
      </div>}
      {exportMessage && <div role="status" className="di-export" onClick={() => setExportMessage('')}>{exportMessage}</div>}
      <div className="di-line di-foot">
        <span className="di-grow di-clip" title={tr('实时缓存 · 最多 2048 条或 2 MiB，超限替换旧事件','Live buffer · 2048 events or 2 MiB')}>
          {filtered.length} / {data.length} {tr('条','events')}　{tr('缓存','Buffer')} {footprint}
          <meter min={0} max={1} value={used}/>
          {missing > 0 && <span className="warn"> {tr('缺口','Gaps')} {missing}</span>}
        </span>
        <button disabled={exporting || !filtered.length} title={t('debug.exportSelection')}
          onClick={async () => {
            setExporting(true);
            setExportMessage('');
            try {
              const path = await invoke<string>('export_debug_island', {selection: filtered, missing: archive ? 0 : missing});
              setExportMessage(t('debug.logsExported') + ' · ' + path.split(/[\\/]/).pop());
            } catch (error) {
              const reason = String(error);
              setExportMessage(t('debug.exportLogsFailed') + ' · ' + (reason === 'NO_ISLAND_EVENTS' ? t('debug.emptyIsland') : reason));
            } finally { setExporting(false); }
          }}><Download size={13}/>{exporting ? '…' : t('debug.exportSelection')}</button>
        <button onClick={async()=>{try{await navigator.clipboard.writeText(safeReport(filtered,missing));copy(tr('已复制','Copied'));}catch{copy(tr('复制失败','Copy failed'));}setTimeout(()=>copy(''),1800);}}><ClipboardCopy size={13}/>{copied||tr('复制脱敏 JSON','Copy safe JSON')}</button>
        <button onClick={()=>{if (!archive) {setEvents([]);setMissing(0);}resume();setInstance('');}}><Trash2 size={13}/>{archive ? tr('关闭回放','Close replay') : tr('清屏','Clear')}</button>
      </div>
    </div>}
  </div>;
}
