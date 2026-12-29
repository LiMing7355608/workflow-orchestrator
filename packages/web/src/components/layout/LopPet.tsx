import { useContext, useEffect, useId, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Activity, BookOpen, ArrowUpRight, Inbox, X, TriangleAlert } from 'lucide-react';
import { fetchRecentFailures, type RecentFailure } from '../../lib/api';
import { findAgent } from '../../data/agents';
import { failureFocusParams } from '../../lib/failure-location';
import { hasActiveModal } from '../../lib/focus-trap';
import { RunListContext } from '../../lib/run-list-source';
import type { WorkflowRunSummary, WorkflowNode } from '../../types/workflow';
import { InboxContext, inboxLabels, inboxIcons } from '../home/WorkbenchInbox';
import { AgentMood } from '../agents/AgentMood';
import './lop-pet.css';

export function failureNotices(runs: WorkflowRunSummary[], failures: RecentFailure[]) {
  const titles = new Map(runs.filter(run => !run.recoveryIssue && run.status !== 'completed')
    .map(run => [run.id, run.title]));
  return failures.flatMap(call => {
    if (!call || !titles.has(call.runId) || !call.nodeId || !call.agentId || !call.id ||
      !Number.isFinite(Date.parse(call.finishedAt))) return [];
    const agent = findAgent(call.agentId === 'codebuddy' ? 'workbuddy' : call.agentId);
    return [{ ended: Date.parse(call.finishedAt), key: JSON.stringify([call.runId, call.id, call.finishedAt]),
      label: (agent?.label ?? call.agentId) + ' 调用失败', title: titles.get(call.runId) + ' · ' + call.nodeId,
      href: '/runs/' + encodeURIComponent(call.runId) + '?' + failureFocusParams(new URLSearchParams(), call.nodeId) }];
  });
}

// First successful read establishes a baseline. Do not play old alerts on startup,
// after reconnecting, or when an older failure resurfaces in the capped feed.
export function trackArrivals(before: Set<string> | undefined, keys: string[]) {
  const added = before && keys.find(key => !before.has(key));
  // Keep current IDs and only a small history of removed ones (transient refresh gaps).
  const current = new Set(keys);
  const removed = [...(before ?? [])].filter(key => !current.has(key)).slice(-128);
  return { added, seen: new Set([...removed, ...current]) };
}

// Reuse run-list refreshes, not another poller. Burst traffic queues at most one
// follow-up; cancelling every request on every snapshot could starve slower reads.
export function failureReader(publish: (calls: RecentFailure[] | null) => void, read = fetchRecentFailures) {
  const controller = new AbortController();
  let queued = false, busy = false, next = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function refresh() {
    if (controller.signal.aborted) return;
    if (busy) { queued = true; return; }
    if (timer !== undefined) return;
    timer = setTimeout(async () => {
      timer = undefined;
      busy = true;
      next = Date.now() + 2_000;
      const data = await read(AbortSignal.any([controller.signal, AbortSignal.timeout(8_000)])).catch(() => null);
      busy = false;
      if (controller.signal.aborted) return;
      publish(Array.isArray(data?.failures) ? data.failures : null);
      if (queued) { queued = false; refresh(); }
    }, Math.max(0, next - Date.now()));
  }
  return { refresh, stop() { controller.abort(); clearTimeout(timer); } };
}

function useCallFailures(runs: WorkflowRunSummary[]) {
  const [calls, setCalls] = useState<RecentFailure[] | null>(null);
  const reader = useRef<ReturnType<typeof failureReader>>();
  const empty = !runs.length;
  useEffect(() => {
    // No live run catalogue yet is not a successful empty failure read.
    // Otherwise first startup/reconnect would announce persisted failures as new.
    if (empty) { setCalls(null); return; }
    const active = failureReader(setCalls);
    reader.current = active;
    return () => { active.stop(); reader.current = undefined; };
  }, [empty]);
  useEffect(() => { reader.current?.refresh(); }, [runs]);
  return calls;
}

const noRuns: WorkflowRunSummary[] = [];

export type LopRunContext = {
  run: WorkflowRunSummary & { nodes?: WorkflowNode[] };
  monitor: boolean;
  onOpen: () => void;
};

type PetMood = React.ComponentProps<typeof AgentMood>['state'];

const runHeadings = {
  running: '本次运行中', paused: '本次已暂停', draft: '任务草案',
  completed: '本次已完成', failed: '本次运行失败', waiting_for_boss: '等待你确认',
};

// A workflow may be running while one branch awaits approval. Count nodes,
// not providers or CLI processes, and never infer activity from a stale snapshot.
function runActivity(run: LopRunContext['run']) {
  const active: WorkflowNode[] = [];
  let waiting = 0;
  if (run.status === 'running' && !run.recoveryIssue) {
    for (const node of run.nodes ?? []) {
      if (node.status === 'running') active.push(node);
      if (node.status === 'waiting_approval') waiting++;
    }
  }
  return { active, waiting };
}

function activityMood({ active, waiting }: ReturnType<typeof runActivity>): PetMood {
  if (active.length > 1) return 'parallel';
  const node = active[0];
  if (node && node.attempts > 1) return 'retrying';
  if (node?.type === 'review') return 'reviewing';
  if (!node && waiting) return 'waiting';
  return 'running';
}

export function collaborationSummary(run: LopRunContext['run'], activity = runActivity(run)) {
  if (run.recoveryIssue) return { heading: '恢复待核验', detail: '先核对运行记录，暂不重跑。' };
  const heading = runHeadings[run.status];
  if (run.status !== 'running' || !run.nodes) return { heading, detail: run.title };
  const { active, waiting } = activity;
  const pose = activityMood(activity);
  const count = pose === 'parallel' ? active.length + ' 个任务并行中'
    : pose === 'reviewing' ? '正在审查'
    : pose === 'retrying' ? '任务正在重试'
    : pose === 'waiting' ? '等待你确认' : heading;
  const detail = active.slice(0, 2).map(node => node.title).join('、');
  return {
    heading: waiting ? count + ' · ' + waiting + ' 项待审批' : count,
    detail: active.length > 2 ? detail + ' 等' : detail || run.title,
  };
}

type PetProps = {
  trigger: React.RefObject<HTMLButtonElement>;
  guideId: string;
  onGuide: () => void;
  mood: PetMood;
  status: string;
  current?: LopRunContext;
  active: WorkflowRunSummary[];
};

export function LopPet({ trigger, guideId, onGuide, mood, status, current, active }: PetProps) {
  const runId = current?.run.id;
  const inbox = useContext(InboxContext);
  const list = useContext(RunListContext);
  const live = list?.source === 'live';
  const runs = live ? list.runs : noRuns;
  const ready = live && !!inbox?.data.ready;
  const entries = ready && inbox ? inbox.data.entries : [];
  const calls = useCallFailures(runs);
  const failures = failureNotices(runs, calls ?? []);
  const [expandedLocation, setExpandedLocation] = useState<ReturnType<typeof useLocation>>();
  const [arrival, setArrival] = useState<string>();
  const pending = ready ? entries.filter(entry => entry.exact !== false) : [];
  const previous = useRef<Set<string>>();
  const lastFailure = useRef<number>();
  const root = useRef<HTMLElement>(null);
  const id = useId();
  const location = useLocation();
  // Tie expansion to this visit, so even popping back to a previous key stays closed.
  const expanded = expandedLocation === location;
  const key = JSON.stringify(pending.map(entry => entry.id));
  const first = failures[0];
  const ended = first?.ended;

  useEffect(() => {
    if (!ready) { previous.current = undefined; return; }
    const keys = JSON.parse(key) as string[];
    const { added, seen } = trackArrivals(previous.current, keys);
    previous.current = seen;
    if (added && !document.hidden && !hasActiveModal()) setArrival(added);
  }, [ready, key]);
  useEffect(() => {
    if (!live || calls === null) { lastFailure.current = undefined; return; }
    if (ended !== undefined && lastFailure.current !== undefined && ended > lastFailure.current &&
      !document.hidden && !hasActiveModal()) setArrival(first?.key);
    lastFailure.current = Math.max(lastFailure.current ?? 0, ended ?? 0);
  }, [live, calls, ended, first?.key]);
  useEffect(() => {
    if (!arrival) return;
    const timer = window.setTimeout(() => setArrival(undefined), 8_000);
    return () => window.clearTimeout(timer);
  }, [arrival]);
  useEffect(() => { setArrival(undefined); }, [location.key]);
  useEffect(() => {
    if (!expanded) return;
    const closeOutside = (event: Event) => { if (!root.current?.contains(event.target as Node)) setExpandedLocation(undefined); };
    document.addEventListener('pointerdown', closeOutside, true);
    document.addEventListener('focusin', closeOutside, true);
    return () => {
      document.removeEventListener('pointerdown', closeOutside, true);
      document.removeEventListener('focusin', closeOutside, true);
    };
  }, [expanded]);

  const fresh = pending.find(entry => entry.id === arrival);
  const notice = first?.key === arrival && first ? first.label : fresh ? inboxLabels[fresh.kind] + ' · ' + fresh.title : '';
  const activity = live && current ? runActivity(current.run) : undefined;
  // Past failures keep their badge; neither a failure elsewhere nor a paused
  // catalogue check can replace a pose driven by the visible live run.
  const face = activity && mood === 'running' ? activityMood(activity)
    : runId || mood === 'running' || mood === 'parallel' || !first ? mood : 'failed';
  const context = current && activity ? collaborationSummary(current.run, activity) : undefined;
  const summary = [first?.label, context?.heading || (!status.includes('待处理') && status), ready && entries.length ? entries.length + ' 项待处理' : ''].filter(Boolean).join('，');
  const close = () => { setExpandedLocation(undefined); trigger.current?.focus(); };
  const target = active.length === 1 ? '/runs/' + encodeURIComponent(active[0]!.id) + '?view=monitor' : '/runs?status=running';
  return <aside className="lop-pet" ref={root} data-lop-pet="" data-lop-dock="rail-session" aria-label="Lop 提醒"
    onKeyDown={event => {
      if (expanded && event.key === 'Escape' && !event.nativeEvent.isComposing) {
        event.preventDefault(); event.stopPropagation(); setExpandedLocation(undefined); trigger.current?.focus();
      }
    }}>
    <button type="button" data-lop-trigger="" data-lop-state={face} ref={trigger} aria-expanded={expanded}
      aria-label={'Lop 工作提醒与操作手册' + (summary ? '，' + summary : '')} aria-controls={expanded ? id : undefined}
      title={summary || '工作提醒与操作手册'} onClick={() => {
        if (!hasActiveModal()) { setArrival(undefined); setExpandedLocation(open => open === location ? undefined : location); }
      }}>
      {/* An overview can load an old failure after a live run. Only the same run
          may animate a handoff; the overview uses verified fresh notices below. */}
      <img src="/workflow-icon.svg" width="32" height="32" alt="" data-mood={face} data-lop-companion="" />
      {first ? <b aria-hidden="true" data-failure="">!</b> : ready && entries.length > 0 &&
        <b aria-hidden="true">{entries.length > 99 ? '99+' : entries.length}</b>}
    </button>
    <div className="lop-whisper" data-notice={!expanded && notice ? fresh ? 'waiting' : 'failed' : ''} role="status" aria-live="polite">{expanded ? '' : notice}</div>
    {expanded && <section id={id} data-lop-panel="" aria-label="工作提醒">
      <header><strong>Lop 工作提醒</strong><button type="button" aria-label="收起提醒" onClick={close}><X size={16}/></button></header>
      <div className="lop-updates">
        {context && current ? <button type="button" className="lop-row lop-current" data-lop-jump={current.monitor ? 'events' : 'monitor'} data-run-state={current.run.status}
          onClick={() => { close(); current.onOpen(); }}>
          <Activity size={17} aria-hidden="true"/>
          <span><strong>{context.heading}</strong><small title={context.detail}>{context.detail}</small></span>
          <em>{current.monitor ? '事件流' : '监控'}</em>
        </button> : live && active.length > 0 && <Link to={target} className="lop-row lop-current" data-lop-jump="active">
          <Activity size={17} aria-hidden="true"/>
          <span><strong>{active.length} 个工作流运行中</strong><small>{active.length === 1 ? active[0]!.title : '查看各个工作流的进度'}</small></span>
          <em>{active.length === 1 ? '监控' : '查看'}</em>
        </Link>}
        {!live && <p>{status || (list?.source === 'demo' ? '演示模式，不显示本地提醒。' : '正在连接本地服务…')}</p>}
        {failures.map(f => <Link key={f.key} to={f.href} className="lop-row" data-lop-jump="failure">
          <TriangleAlert size={16} aria-hidden="true"/>
          <span><strong>{f.label}</strong><small title={f.title}>{f.title}</small></span><em>查事件</em>
        </Link>)}
        {pending.slice(0, 2).map(item => {
          const Icon = inboxIcons[item.kind];
          return <Link key={item.id} className="lop-row" data-lop-jump="pending" to={item.href}>
            <Icon size={16} aria-hidden="true"/>
            <span><strong>{inboxLabels[item.kind]}</strong><small title={item.title}>{item.title}</small></span>
            <ArrowUpRight size={15} aria-hidden="true"/>
          </Link>;
        })}
        {live && !ready && <p>待办尚未核实</p>}
        {live && runs.length > 0 && calls === null && <p>暂无可核实的调用记录</p>}
        {ready && !entries.length && (!runs.length || calls !== null) && !failures.length && !context && !active.length &&
          <p>现在没有需要你处理的提醒。</p>}
      </div>
      <div className="lop-actions">
        <button type="button" data-lop-jump="guide" aria-haspopup="dialog" aria-controls={guideId}
          onClick={() => { close(); onGuide(); }}>
          <BookOpen size={15} aria-hidden="true"/>操作手册
        </button>
        {live && inbox && <button type="button" data-lop-jump="inbox" aria-haspopup="dialog" onClick={() => {
          trigger.current?.focus(); if (inbox.open()) setExpandedLocation(undefined);
        }}><Inbox size={15} aria-hidden="true"/>全局待处理{ready && entries.length ? ' · ' + entries.length : ''}</button>}
      </div>
    </section>}
  </aside>;
}
