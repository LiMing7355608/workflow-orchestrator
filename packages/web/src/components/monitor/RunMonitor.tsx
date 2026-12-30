import { ArrowUpRight, ChevronDown, GanttChart } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { fetchAgentActivity, fetchBlackboard, fetchPlanDraft } from '../../lib/api';
import { useLiveRefresh } from '../../lib/use-api';
import { useLiveSnapshot } from '../../lib/use-live-snapshot';
import type { AgentInterval, PlanDraftView } from '../../types/operations';
import type { WorkflowRunDetail } from '../../types/workflow';
import type { ChatMember } from '../run/MemberChatPanel';
import { TaskChainSync } from './TaskChainSync';
import { MonitorAgents } from './MonitorAgents';
import { MonitorConnections } from './MonitorConnections';
import { deliverySignalEvidence } from './monitor-delivery-pulse';
import { MonitorCoordinator } from './MonitorCoordinator';
import { MonitorDeliveries } from './MonitorDeliveries';

import { MonitorTimeline } from './MonitorTimeline';
import { monitorAgentViews, buildTasks, callState, monitorCalls, summarizeMonitorFlow, type MonitorAgent, type MonitorTask } from './monitor-data';
import { concurrentTasks } from './relay-model';
import './monitor.css';
import './monitor-atlas.css';
import './monitor-fleet.css';


const noCalls: AgentInterval[] = [];

export function RunMonitor({ run, onCall, onNode, onMember, onPlan, onEvents }: {
  run: WorkflowRunDetail;
  onCall: (call: AgentInterval) => void;
  onNode: (id: string) => void;
  onMember: (member: ChatMember) => void;
  onPlan: () => void;
  onEvents: () => void;
}) {
  // RunMonitor is keyed by run id. Coalesce event bursts: a slow read must
  // complete even if the next SSE invalidation arrives before its response.
  const { data, refresh, loading } = useLiveSnapshot(() => fetchAgentActivity(run.id));
  const { data: board, refresh: refreshBoard, loading: boardLoading } = useLiveSnapshot(() => fetchBlackboard(run.id));
  useLiveRefresh(true, refresh, { runId: run.id, refreshIntervalMs: 150,
    accepts: ({ raw }) => !raw?.type || (raw.type === 'agent.activity' || raw.type === 'agent.usage') });
  useLiveRefresh(true, refreshBoard, { runId: run.id, refreshIntervalMs: 400,
    accepts: ({ raw }) => !raw?.type || raw.type === 'blackboard.updated' ||
      raw.type === 'node.completed' || raw.type === 'node.artifact' || raw.type === 'node.published' || raw.type === 'node.recovery.saved' || raw.type === 'node.merged' || raw.type === 'run.completed' });
  const [draft, setDraft] = useState<PlanDraftView | null>(null);
  const [picked, setPicked] = useState<AgentInterval>();
  const [selected, setSelected] = useState<string>();
  const [timelineAgent, setTimelineAgent] = useState<string>();
  const timeline = useRef<HTMLDetailsElement>(null);
  const topology = useRef<HTMLDivElement>(null);
  const deliverySignals = useMemo(() => data?.mode === 'real' && board ? deliverySignalEvidence(run.nodes,board) : null, [data?.mode,run.nodes,board]);
  const waiting = useMemo(() => data?.pool?.waiting.filter(t => t.runId === run.id) ?? [], [data?.pool, run.id]);
  const calls = useMemo(() => monitorCalls(run.id, data?.intervals ?? noCalls, waiting, run.nodes),
    [run.id, run.nodes, data?.intervals, waiting]);
  const started = useMemo(() => calls.filter(call => callState(call) !== 'waiting'), [calls]);
  const { blocked, blockedReason, blockedDependants } = useMemo(() => summarizeMonitorFlow(run), [run]);
  const tasks = useMemo(() => {
    const owners = new Map(run.nodes.map(n => [n.id,n.agentId]));
    const reasons = new Map(waiting.filter(t => owners.get(t.nodeId) === t.agentId).map(t => [t.nodeId,t.reason]));
    return buildTasks(run, draft, reasons, calls);
  }, [run, draft, waiting, calls]);
  const { history: historyAgents, fleet: agents } = useMemo(
    () => monitorAgentViews(tasks, calls, run),
    [tasks, calls, run]);
  const parallelTasks=useMemo(()=>concurrentTasks(tasks,run.id,calls),[tasks,run.id,calls]);
  const activeIds=useMemo(()=>new Set(parallelTasks.map(t=>t.id)),[parallelTasks]);
  const coordinationCalls = tasks.length === 0 ? calls.filter((call) =>
    call.role === 'plan' || call.role === 'check' || call.role === 'amend' || call.role === 'spec').slice(0, 6) : noCalls;
  const active = started.filter(call => callState(call) === 'running');
  const current = active.length;
  const working = agents.filter(agent => agent.calls.some(call => callState(call) === 'running')).length;
  const live = run.status === 'running' || run.status === 'waiting_for_boss';
  const clockRunning = live || current > 0 || waiting.length > 0 || tasks.some((task) =>
    task.state === 'running' || task.node?.status === 'waiting_approval');
  const draftRevision = run.planDraft?.revision;
  // SSE remains the fast path. While this monitor is mounted and active a
  // missed lifecycle/activity notice cannot strand its currently visible reel.
  const monitorActive=live||current>0||waiting.length>0;
  useEffect(()=>{
    if(!monitorActive)return;
    const timer=window.setInterval(()=>{if(!document.hidden)refresh();},4000);
    return()=>window.clearInterval(timer);
  },[monitorActive,refresh]);


  useEffect(() => {
    if (!draftRevision) { setDraft(null); return; }
    const controller = new AbortController();
    void fetchPlanDraft(run.id, controller.signal).then((next) => {
      if (!controller.signal.aborted) setDraft(next);
    }).catch(() => {
      if (!controller.signal.aborted) setDraft(null);
    });
    return () => controller.abort();
  }, [run.id, draftRevision]);

  function openCall(call: AgentInterval) {
    setPicked(call);
    setSelected(agents.find(agent => agent.calls.includes(call))?.id);
    onCall(call);
  }

  function openTask(task: MonitorTask) {
    setSelected(agents.find(agent => agent.tasks.includes(task))?.id);
    if (task.node) onNode(task.id);
    else onPlan();
  }

  function focusHistory(id: string) {
    setTimelineAgent(id); setSelected(id);
    if (timeline.current) timeline.current.open = true;
    timeline.current?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    timeline.current?.focus({ preventScroll: true });
  }

  function openAgent(agent: MonitorAgent) {
    if (agent.completedCoordination) { focusHistory(agent.id); return; }
    setSelected(agent.id);
    const nodeId = agent.currentTask?.node?.id ?? agent.currentCall?.nodeId;
    if (!agent.tasks.length && agent.currentCall && agent.currentCall.role !== 'dialogue') {
      openCall(agent.currentCall);
      return;
    }
    if (agent.tasks.length && !agent.currentTask?.node) { onPlan(); return; }
    onMember({
      id: agent.agentId ?? agent.id, label: agent.label, logo: agent.logo,
      roleId: agent.roleId, roleLabel: agent.roleLabel, preferredNodeId: nodeId,
      taskIds: agent.tasks.map(task => task.id),
    });
  }

  const scheduled = agents.filter(a=>a.tasks.some(t=>t.state==='running')).length;
  const label = data?.mode === 'mock' ? '运行回放' : data ? '运行记录' : loading ? '正在连接' : '调用记录暂不可用';

  const rework=run.pendingApprovals?.some(a=>a.reworkOnly&&a.nodeId===blocked?.id);
  const alert = blocked && <button type="button" className="monitor-phase-gate monitor-phase-gate-compact" onClick={() => onNode(blocked.id)} title={blocked.title + " · " + blockedReason} aria-label={blocked.title + " · " + blockedReason + (blockedDependants > 0 ? " · " + blockedDependants + " 个直接下游等待" : "")}>
      <span className="monitor-phase-gate-mark" aria-hidden="true" />
      <span>{rework?'查看返工回执':'阻塞详情'}{blockedDependants > 0 ? ' · ' + blockedDependants + ' 下游' : ''}</span>
      <ArrowUpRight aria-hidden="true" />
    </button>;
  return <div className="run-monitor monitor-atlas" data-monitor-skin="light">
    <MonitorDeliveries key={run.id} run={run} board={board} boardLoading={boardLoading} onNode={onNode} onEvents={onEvents} renderTopology={(delivery, openDelivery) => <div ref={topology} data-density="detail" className="monitor-topology detail-topology" role="region" aria-label="蓝色线表示派发，绿色线表示回传；实际产物或报告落盘时对应连线短暂流动">
      <MonitorConnections topology={topology} selected={selected} runId={run.id} deliveryEvidence={deliverySignals} />
      <TaskChainSync floatingWheel root={topology} tasks={tasks} agents={agents} coordinationCalls={coordinationCalls} activeTaskIds={activeIds} key={run.id}>
      <MonitorAgents fleetCompact confirmedActive={activeIds} agents={agents} coordinationCalls={coordinationCalls} selected={selected}
        onTimeline={focusHistory} onOpen={openAgent} onTask={openTask} onCall={openCall} />
      <MonitorCoordinator parallelTasks={parallelTasks} run={run} tasks={tasks} calls={calls} coordinationCalls={coordinationCalls} onTask={openTask} onCall={openCall}
        onDelivery={openDelivery} blocker={alert} />
      </TaskChainSync>
      {delivery}
    </div>} />
    <details className="monitor-history" ref={timeline} tabIndex={-1} aria-label="成员调用追踪">
      <summary className="monitor-history-trigger" title={label}>
        <GanttChart aria-hidden="true" /><span>调用时间轴</span><span className="monitor-history-count">{started.length} 次调用</span><ChevronDown className="monitor-history-chevron" aria-hidden="true" />
      </summary>
      <div className="monitor-history-context" aria-label="运行记录状态">
        <span>{label}</span>
        {data && <span aria-label="当前调度状态">{working || scheduled}{!working && scheduled ? ' 位调度中' : ' 位工作中'} · {current} 项调用{waiting.length > 0 ? ' · ' + waiting.length + ' 项排队' : ''}</span>}
        <span title="蓝线表示主持派发，绿线表示成员回传">蓝线 派发 · 绿线 回传</span>
      </div>
      <MonitorTimeline directDetails live={live} availability={data ? 'ready' : loading ? 'loading' : 'unavailable'} agents={historyAgents} nodes={run.nodes} clockRunning={clockRunning} picked={picked?.id} focusAgent={timelineAgent}
        onFocusAgent={(id) => { setTimelineAgent(id); setSelected(id); }} onCall={openCall} onNode={onNode} />
    </details>
    {((!loading && !data) || (!boardLoading && !board)) && <div className="monitor-actions monitor-retry-actions">
      {!data && !loading && <button type="button" data-monitor-retry="activity" onClick={refresh}>重读调用记录</button>}
      {!board && !boardLoading && <button type="button" data-monitor-retry="board" onClick={refreshBoard}>重读交付记录</button>}
    </div>}
  </div>;
}
