import { useContext, useEffect, useId, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { BookOpen, ArrowUpRight, Inbox, X } from 'lucide-react';
import { fetchRecentFailures, type RecentFailure } from '../../lib/api';
import { findAgent } from '../../data/agents';
import { failureFocusParams } from '../../lib/failure-location';
import { hasActiveModal } from '../../lib/focus-trap';
import { RunListContext } from '../../lib/run-list-source';
import type { WorkflowRunSummary } from '../../types/workflow';
import { InboxContext, inboxLabels, type InboxEntry } from '../home/WorkbenchInbox';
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

type PetProps = {
  trigger: React.RefObject<HTMLButtonElement>;
  guideId: string;
  onGuide: () => void;
  mood: React.ComponentProps<typeof AgentMood>['state'];
  status: string;
  runId?: string;
};

export function LopPet({ trigger, guideId, onGuide, mood, status, runId }: PetProps) {
  const inbox = useContext(InboxContext);
  const list = useContext(RunListContext);
  const live = list?.source === 'live';
  const runs = live ? list.runs : noRuns;
  const ready = live && !!inbox?.data.ready;
  const entries = ready && inbox ? inbox.data.entries : [];
  const calls = useCallFailures(runs);
  const failures = failureNotices(runs, calls ?? []);
  const [expanded, setExpanded] = useState(false);
  const [arrival, setArrival] = useState<string>();
  const pending = ready ? entries.filter(entry => entry.exact !== false) : [];
  const previous = useRef<Set<string>>();
  const lastFailure = useRef<number>();
  const root = useRef<HTMLElement>(null);
  const id = useId();
  const location = useLocation();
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
  useEffect(() => { setExpanded(false); setArrival(undefined); }, [location.key]);
  useEffect(() => {
    if (!expanded) return;
    const closeOutside = (event: Event) => { if (!root.current?.contains(event.target as Node)) setExpanded(false); };
    document.addEventListener('pointerdown', closeOutside, true);
    document.addEventListener('focusin', closeOutside, true);
    return () => {
      document.removeEventListener('pointerdown', closeOutside, true);
      document.removeEventListener('focusin', closeOutside, true);
    };
  }, [expanded]);

  const fresh = pending.find(entry => entry.id === arrival);
  const notice = first?.key === arrival && first ? first.label : fresh ? inboxLabels[fresh.kind] + ' · ' + fresh.title : '';
  const face = runId ? mood : first ? 'failed' : mood;
  const summary = [first?.label, !status.includes('待处理') && status, ready && entries.length ? entries.length + ' 项待处理' : ''].filter(Boolean).join('，');
  return <aside className="lop-pet" ref={root} data-lop-pet="" aria-label="Lop 提醒"
    onKeyDown={event => {
      if (expanded && event.key === 'Escape' && !event.nativeEvent.isComposing) {
        event.preventDefault(); event.stopPropagation(); setExpanded(false); trigger.current?.focus();
      }
    }}>
    <button type="button" data-lop-trigger="" ref={trigger} aria-expanded={expanded}
      aria-label={'Lop 工作提醒与操作手册' + (summary ? '，' + summary : '')} aria-controls={expanded ? id : undefined}
      title={summary || '工作提醒与操作手册'} onClick={() => {
        if (!hasActiveModal()) { setArrival(undefined); setExpanded(!expanded); }
      }}>
      <AgentMood key={runId} state={face} companion />
      {first ? <b aria-hidden="true">!</b> : ready && entries.length > 0 &&
        <b aria-hidden="true">{entries.length > 99 ? '99+' : entries.length}</b>}
    </button>
    <div className="lop-whisper" data-notice={!expanded && notice ? fresh ? 'waiting' : 'failed' : ''} role="status" aria-live="polite">{expanded ? '' : notice}</div>
    {expanded && <section id={id} data-lop-panel="" aria-label="工作提醒">
      <header><strong>Lop 提醒</strong><button type="button" aria-label="收起提醒"
        onClick={() => { setExpanded(false); trigger.current?.focus(); }}><X size={15}/></button></header>
      <button type="button" data-lop-jump="guide" aria-haspopup="dialog" aria-controls={guideId}
        onClick={() => { trigger.current?.focus(); setExpanded(false); onGuide(); }}>
        <BookOpen size={15} aria-hidden="true"/>操作手册与快捷跳转
      </button>
      {!live && <p>{status || (list?.source === 'demo' ? '演示模式，不显示本地提醒。' : '正在连接本地服务…')}</p>}
      {failures.map(f => <Link key={f.key} to={f.href} data-lop-jump="failure">
        <strong>{f.label}</strong><span>{f.title}</span><ArrowUpRight size={15} aria-hidden="true"/>
      </Link>)}
      {pending.slice(0, 2).map(item => <Link key={item.id} data-lop-jump="pending" to={item.href}>
        <strong>{inboxLabels[item.kind]}</strong><span>{item.title}</span><ArrowUpRight size={15} aria-hidden="true"/>
      </Link>)}
      {live && !ready && <p>待办尚未核实</p>}
      {live && runs.length > 0 && calls === null && <p>暂无可核实的调用记录</p>}
      {ready && !entries.length && (!runs.length || calls !== null) && !failures.length && <p>现在没有需要你处理的提醒。</p>}
      {live && inbox && <button type="button" data-lop-jump="inbox" aria-haspopup="dialog" onClick={() => {
        trigger.current?.focus(); if (inbox.open()) setExpanded(false);
      }}><Inbox size={15} aria-hidden="true"/>全局待处理{ready ? ' · ' + entries.length : ''}</button>}
    </section>}
  </aside>;
}
