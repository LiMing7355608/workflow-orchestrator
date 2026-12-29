import { Activity, ArrowUpRight } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { fetchAgentActivity, fetchBlackboard, fetchPlanDraft } from '../../lib/api';
import { useLiveRefresh } from '../../lib/use-api';
import { useLiveSnapshot } from '../../lib/use-live-snapshot';
import type { AgentInterval, PlanDraftView } from '../../types/operations';
import type { WorkflowRunDetail } from '../../types/workflow';
import type { ChatMember } from '../run/MemberChatPanel';
import { TaskChainSync } from './TaskChainSync';
import { RouteOverview } from './RouteOverview';
import { MonitorAgents } from './MonitorAgents';
import { MonitorConnections } from './MonitorConnections';
import { MonitorCoordinator } from './MonitorCoordinator';
import { MonitorDeliveries } from './MonitorDeliveries';
import { TokenUsageDetails } from './TokenUsageDetails';

import { MonitorTimeline } from './MonitorTimeline';
import { buildAgents, buildTasks, callState, monitorCalls, summarizeMonitorFlow, type MonitorAgent, type MonitorTask } from './monitor-data';
import './monitor.css';
import './monitor-atlas.css';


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
  const { data, reload, refresh, loading } = useLiveSnapshot(() => fetchAgentActivity(run.id));
  const { data: board, refresh: refreshBoard, loading: boardLoading } = useLiveSnapshot(() => fetchBlackboard(run.id));
  useLiveRefresh(true, refresh, { runId: run.id, refreshIntervalMs: 150,
    accepts: ({ raw }) => !raw?.type || (raw.type === 'agent.activity' || raw.type === 'agent.usage') });
  useLiveRefresh(true, refreshBoard, { runId: run.id, refreshIntervalMs: 400,
    accepts: ({ raw }) => !raw?.type || raw.type === 'blackboard.updated' ||
      raw.type === 'node.completed' || raw.type === 'node.recovery.saved' || raw.type === 'node.merged' });
  const [draft, setDraft] = useState<PlanDraftView | null>(null);
  const [picked, setPicked] = useState<AgentInterval>();
  const [selected, setSelected] = useState<string>();
  const [focused, setFocused] = useState<string>();
  const [timelineAgent, setTimelineAgent] = useState<string>();
  const timeline = useRef<HTMLDetailsElement>(null);
  const topology = useRef<HTMLDivElement>(null);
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
  const agents = useMemo(() => buildAgents(tasks, calls), [tasks, calls]);
  const coordinationCalls = tasks.length === 0 ? calls.filter((call) =>
    call.role === 'plan' || call.role === 'check' || call.role === 'amend' || call.role === 'spec').slice(0, 6) : noCalls;
  const active = started.filter(call => callState(call) === 'running');
  const current = active.length;
  const working = agents.filter(agent => agent.calls.some(call => callState(call) === 'running')).length;
  const live = run.status === 'running' || run.status === 'waiting_for_boss';
  const clockRunning = live || current > 0 || waiting.length > 0 || tasks.some((task) =>
    task.state === 'running' || task.node?.status === 'waiting_approval');
  const draftRevision = run.planDraft?.revision;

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

  function openAgent(agent: MonitorAgent) {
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

  const [mode,setMode]=useState<'normal'|'compact'|'detail'>('normal');
  const overview=mode!=='detail' && tasks.length>0 && agents.length>0;
  const scheduled = agents.filter(a=>a.tasks.some(t=>t.state==='running')).length;
  const label = data?.mode === 'mock' ? '运行回放' : data ? '运行记录' : loading ? '正在连接' : '调用记录暂不可用';

  return <div className="run-monitor monitor-atlas" data-monitor-skin="light">
    <header className="monitor-header">
      <div>
        <h2><Activity aria-hidden="true" />Agent 监控</h2>
        <p className="monitor-live"><span data-live={current > 0} aria-hidden="true" />{label}
          {data && <><span className="monitor-header-divider" aria-hidden="true" />
            <strong>{working || scheduled}</strong> {working?'个 Agent 工作中':scheduled?'个成员调度中':'个 Agent 工作中'} <strong>{current}</strong> 项调用
            {waiting.length > 0 && <span> · {waiting.length} 项排队</span>}</>}
        </p>
      </div>
      {((!loading && !data) || (!boardLoading && !board)) && <div className="monitor-actions">
        {!data && !loading && <button type="button" data-monitor-retry="activity" onClick={refresh}>重读调用记录</button>}
        {!board && !boardLoading && <button type="button" data-monitor-retry="board" onClick={refreshBoard}>重读交付记录</button>}
      </div>}
    </header>


    {blocked && <button type="button" className="monitor-phase-gate" onClick={() => onNode(blocked.id)}>
      <span className="monitor-phase-gate-mark" aria-hidden="true" />
      <span><strong>{blocked.title}</strong> · {blockedReason}{blockedDependants > 0 ? ' · ' + blockedDependants + ' 个直接下游等待' : ''}</span>
      <ArrowUpRight aria-hidden="true" />
    </button>}
    <div className="monitor-map-caption">
      <div><strong>协作拓扑</strong>{tasks.length>0 && agents.length>0 && <div className="route-modes" role="group" aria-label="走线图密度">
        {(['normal','compact','detail'] as const).map(value=><button type="button" key={value}
          aria-pressed={mode===value} onClick={()=>setMode(value)}>
          {{normal:'标准',compact:'紧凑',detail:'详情'}[value]}
        </button>)}
      </div>}</div>
      <div className="monitor-map-legend" aria-label="连线图例">
        <span><i data-mark="active" />活动</span><span><i data-mark="idle" />等待</span><span><i data-mark="issue" />失败</span>

      </div>
    </div>
    <MonitorDeliveries key={run.id} run={run} board={board} boardLoading={boardLoading} onNode={onNode} onEvents={onEvents} renderTopology={(delivery, openDelivery) => <div ref={topology} data-density={mode} className={overview?"monitor-topology route-map":"monitor-topology"}
      onPointerOver={(event) => setFocused((event.target as Element).closest<HTMLElement>('[data-flow-row]')?.dataset.flowRow)}
      onPointerLeave={() => setFocused(undefined)}
      onFocusCapture={(event) => setFocused(event.target.closest<HTMLElement>('[data-flow-row]')?.dataset.flowRow)}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(undefined);
      }}>
      <MonitorConnections topology={topology} selected={selected} focused={focused} />
      {overview?<RouteOverview followEnabled={mode==='normal'} agents={agents} tasks={tasks} run={run} usage={data?.tokenUsage}
        planner={calls.find(c=>c.role==='plan'||c.role==='amend')} onAgent={openAgent} onTask={openTask} onDelivery={openDelivery}/>:
      <TaskChainSync root={topology} tasks={tasks} agents={agents} coordinationCalls={coordinationCalls} key={run.id}>
      <MonitorAgents usage={data?.tokenUsage} agents={agents} coordinationCalls={coordinationCalls} selected={selected}
        onTimeline={(id) => {
          setTimelineAgent(id); setSelected(id);
          if (timeline.current) timeline.current.open = true;
          timeline.current?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
          timeline.current?.focus({ preventScroll: true });
        }} onOpen={openAgent} onTask={openTask} onCall={openCall} />
      <MonitorCoordinator run={run} tasks={tasks} calls={calls} coordinationCalls={coordinationCalls} onTask={openTask} onCall={openCall}
        onDelivery={openDelivery} />
      </TaskChainSync>}
      {delivery}
    </div>} />
    <details className="monitor-history" ref={timeline} tabIndex={-1} aria-label="成员调用追踪">
      <summary>调用时间轴 · {started.length} 次调用</summary>
      <MonitorTimeline live={live} availability={data ? 'ready' : loading ? 'loading' : 'unavailable'} agents={agents} nodes={run.nodes} clockRunning={clockRunning} picked={picked?.id} focusAgent={timelineAgent}
        onFocusAgent={(id) => { setTimelineAgent(id); setSelected(id); }} onCall={openCall} onNode={onNode} />
      <TokenUsageDetails key={run.id} runId={run.id} usage={data?.tokenUsage} nodes={run.nodes} onNode={onNode} reload={reload} loading={loading} />
    </details>
  </div>;
}
