import { Activity, ClipboardList, Code2, MessageSquare, PanelRightOpen, ShieldCheck } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { fetchAgentActivity, fetchBlackboard, fetchPlanDraft } from '../../lib/api';
import { useApiResource, useLiveRefresh } from '../../lib/use-api';
import type { AgentInterval, PlanDraftView } from '../../types/operations';
import type { WorkflowRunDetail } from '../../types/workflow';
import { MonitorAgents } from './MonitorAgents';
import { MonitorConnections } from './MonitorConnections';
import { MonitorCoordinator } from './MonitorCoordinator';
import { MonitorDeliveries } from './MonitorDeliveries';
import { MonitorPhases } from './MonitorPhases';
import { MonitorTimeline, useMonitorClock } from './MonitorTimeline';
import { buildAgents, buildTasks, type MonitorAgent, type MonitorTask } from './monitor-data';
import './monitor.css';
import './monitor-atlas.css';

const roleEntries = [
  { id: 'product', label: '产品经理', icon: ClipboardList },
  { id: 'engineer', label: '工程师', icon: Code2 },
  { id: 'reviewer', label: '审查员', icon: ShieldCheck },
] as const;
export type MonitorChatRole = (typeof roleEntries)[number]['id'];

const noCalls: AgentInterval[] = [];

export function RunMonitor({ run, onCall, onNode, onMember, onRole, onPlan, onEvents, onDialogue, onContext }: {
  run: WorkflowRunDetail;
  onCall: (call: AgentInterval) => void;
  onNode: (id: string) => void;
  onMember: (member: { id: string; label: string; preferredNodeId?: string }) => void;
  onRole: (role: MonitorChatRole) => void;
  onPlan: () => void;
  onEvents: () => void;
  onDialogue: () => void;
  onContext: () => void;
}) {
  const { data, source, reload, loading } = useApiResource(() => fetchAgentActivity(run.id), null);
  const { data: board, reload: reloadBoard } = useApiResource(() => fetchBlackboard(run.id), null);
  useLiveRefresh(source === 'live', reload, { runId: run.id, refreshIntervalMs: 150,
    accepts: ({ raw }) => !raw?.type || raw.type === 'agent.activity' });
  useLiveRefresh(source === 'live', reloadBoard, { runId: run.id, refreshIntervalMs: 400,
    accepts: ({ raw }) => !raw?.type || raw.type === 'blackboard.updated' ||
      raw.type === 'node.completed' || raw.type === 'node.recovery.saved' || raw.type === 'node.merged' });
  const [draft, setDraft] = useState<PlanDraftView | null>(null);
  const [picked, setPicked] = useState<AgentInterval>();
  const [selected, setSelected] = useState<string>();
  const [focused, setFocused] = useState<string>();
  const [timelineAgent, setTimelineAgent] = useState<string>();
  const timeline = useRef<HTMLDivElement>(null);
  const topology = useRef<HTMLDivElement>(null);
  const calls = data?.intervals ?? noCalls;
  const tasks = useMemo(() => buildTasks(run, draft), [run, draft]);
  const agents = useMemo(() => buildAgents(tasks, calls), [tasks, calls]);
  const coordinationCalls = tasks.length === 0 ? calls.filter((call) =>
    call.role === 'plan' || call.role === 'check' || call.role === 'amend' || call.role === 'spec').slice(0, 6) : noCalls;
  const current = calls.filter((call) => call.status === 'running').length;
  const working = new Set(calls.filter((call) => call.status === 'running').map((call) => call.agentId)).size;
  const clockRunning = current > 0 || tasks.some((task) =>
    task.state === 'running' || task.node?.status === 'waiting_approval');
  const now = useMonitorClock(clockRunning);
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
    setSelected(call.agentId);
    onCall(call);
  }

  function openTask(task: MonitorTask) {
    setSelected(task.agentId);
    if (task.node) onNode(task.id);
    else onPlan();
  }

  function openAgent(agent: MonitorAgent) {
    setSelected(agent.id);
    const nodeId = agent.currentTask?.node?.id ?? agent.currentCall?.nodeId;
    onMember({ id: agent.id, label: agent.label, ...(nodeId ? { preferredNodeId: nodeId } : {}) });
  }

  const label = data?.mode === 'mock' ? '运行回放' : data ? '运行记录' : loading ? '正在连接' : '调用记录暂不可用';

  return <div className="run-monitor monitor-atlas" data-monitor-skin="light">
    <header className="monitor-header">
      <div>
        <h2><Activity aria-hidden="true" />Agent 监控</h2>
        <p className="monitor-live"><span data-live={current > 0} aria-hidden="true" />{label}
          {data && <><span className="monitor-header-divider" aria-hidden="true" />
            <strong>{working}</strong> 个 Agent 工作中 <strong>{current}</strong> 项调用</>}
        </p>
      </div>
      <div className="monitor-actions">
        <button type="button" onClick={onDialogue} aria-haspopup="dialog"><MessageSquare aria-hidden="true" />总控对话</button>
        <button type="button" onClick={onContext} aria-haspopup="dialog"><PanelRightOpen aria-hidden="true" />运行概览</button>

      </div>
    </header>
    <div className="monitor-role-entry" aria-label="角色对话" role="group">
      <span>角色对话</span>
      {roleEntries.map(({ id, label, icon: Icon }) => <button type="button" key={id} data-monitor-role={id}
        aria-label={'与' + label + '交流'} aria-haspopup="dialog" onClick={() => onRole(id)}>
        <Icon aria-hidden="true" />{label}
      </button>)}
    </div>
    <div className="monitor-map-caption">
      <div><strong>协作拓扑</strong><small>成员、任务与交付</small></div>
      <div className="monitor-map-legend" aria-label="连线图例">
        <span><i data-mark="active" />活动</span><span><i data-mark="idle" />等待</span><span><i data-mark="issue" />失败</span>
      </div>
    </div>
    <MonitorDeliveries key={run.id} run={run} board={board} onNode={onNode} onEvents={onEvents} renderTopology={(delivery, openDelivery) => <div ref={topology} className="monitor-topology"
      onPointerOver={(event) => setFocused((event.target as Element).closest<HTMLElement>('[data-flow-row]')?.dataset.flowRow)}
      onPointerLeave={() => setFocused(undefined)}
      onFocusCapture={(event) => setFocused(event.target.closest<HTMLElement>('[data-flow-row]')?.dataset.flowRow)}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(undefined);
      }}>
      <MonitorConnections topology={topology} selected={selected} focused={focused} />
      <MonitorAgents agents={agents} coordinationCalls={coordinationCalls} selected={selected} now={now}
        onTimeline={(id) => {
          setTimelineAgent(id); setSelected(id);
          timeline.current?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
          timeline.current?.focus({ preventScroll: true });
        }} onOpen={openAgent} onTask={openTask} onCall={openCall} />
      <MonitorCoordinator run={run} tasks={tasks} calls={calls} coordinationCalls={coordinationCalls} onTask={openTask} onCall={openCall}
        onDelivery={openDelivery} />
      {delivery}
    </div>} />
    <div ref={timeline} tabIndex={-1} aria-label="成员调用追踪">
      <MonitorTimeline agents={agents} nodes={run.nodes} now={now} picked={picked?.id} focusAgent={timelineAgent}
        onFocusAgent={(id) => { setTimelineAgent(id); setSelected(id); }} onCall={openCall} onNode={onNode} />
    </div>
    <MonitorPhases run={run} onPlan={onPlan} onNode={onNode} onEvents={onEvents} />
  </div>;
}
