import { Activity, ArrowRight, MessageSquare, PanelRightOpen } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { fetchAgentActivity, fetchBlackboard, fetchPlanDraft } from '../../lib/api';
import { useApiResource, useLiveRefresh } from '../../lib/use-api';
import type { AgentInterval, PlanDraftView } from '../../types/operations';
import type { WorkflowRunDetail } from '../../types/workflow';
import { MonitorAgents } from './MonitorAgents';
import { MonitorConnections } from './MonitorConnections';
import { MonitorCoordinator } from './MonitorCoordinator';
import { MonitorDeliveries } from './MonitorDeliveries';
import { MonitorTimeline, useMonitorClock } from './MonitorTimeline';
import { buildAgents, buildTasks, summarizeMonitorFlow, type MonitorAgent, type MonitorTask } from './monitor-data';
import './monitor.css';

const noCalls: AgentInterval[] = [];

import { PublicRunOutput } from '../run/PublicRunOutput';

export function RunMonitor({ run, onCall, onNode, onPlan, onEvents, onDialogue, onContext }: {
  run: WorkflowRunDetail;
  onCall: (call: AgentInterval) => void;
  onNode: (id: string) => void;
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
  const flow = useMemo(() => summarizeMonitorFlow(run), [run]);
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
    if (agent.currentCall?.status === 'running') openCall(agent.currentCall);
    else if (agent.currentTask?.state === 'failed') openTask(agent.currentTask);
    else if (agent.currentCall) openCall(agent.currentCall);
    else if (agent.currentTask) openTask(agent.currentTask);
  }

  const label = data?.mode === 'mock' ? '运行回放' : data ? '运行记录' : loading ? '正在连接' : '调用记录暂不可用';

  return <div className="run-monitor">
    <header className="monitor-header">
      <div>
        <h2><Activity aria-hidden="true" />Agent 监控</h2>
        <p className="monitor-live"><span data-live={current > 0} aria-hidden="true" />{label}
          {data && <><span className="monitor-header-divider" aria-hidden="true" />
            <strong>{working}</strong> 个 Agent 工作中 <strong>{current}</strong> 项调用</>}
        </p>
      </div>
      <div className="monitor-actions">
        <button type="button" onClick={onDialogue} aria-haspopup="dialog"><MessageSquare aria-hidden="true" />总控与角色对话</button>
        <button type="button" onClick={onContext} aria-haspopup="dialog"><PanelRightOpen aria-hidden="true" />运行概览</button>
      </div>
    </header>
    <PublicRunOutput events={run.events} onHistory={onEvents} />
    <section className="monitor-flow" aria-label="运行进展">
      <button type="button" className="monitor-flow-stop" onClick={onPlan}>
        <span>01 · 任务方案</span>
        <strong>{flow.total ? '任务图已确认' : run.planDraft ? '草案待确认' : run.planFailure ? '拆解未通过' : '等待任务图'}</strong>
        <ArrowRight aria-hidden="true" />
      </button>
      <div className="monitor-flow-stop">
        <span>02 · 执行进度</span>
        <strong>{flow.total ? `${flow.done} / ${flow.total} 节点完成` : '尚未派发'}</strong>
        {flow.total > 0 && <i className="monitor-flow-progress" role="progressbar" aria-label="已完成的任务节点"
          aria-valuemin={0} aria-valuemax={flow.total} aria-valuenow={flow.done}>
          <i style={{ transform: `scaleX(${flow.done / flow.total})` }} />
        </i>}
      </div>
      <button type="button" className="monitor-flow-stop" onClick={() => flow.blocked ? onNode(flow.blocked.id) : onEvents()}>
        <span>03 · 下一步</span>
        <strong>{flow.blocked?.title ?? (flow.running ? `${flow.running} 个节点执行中` : '查看运行事件')}</strong>
        {flow.blocked && <small title={flow.blockedReason}>{flow.blockedReason}{flow.blockedDependants > 0 ? ' · ' + flow.blockedDependants + ' 个直接下游待执行' : ''}</small>}
        <ArrowRight aria-hidden="true" />
      </button>
      <button type="button" className="monitor-flow-stop" onClick={() => flow.delivery ? onNode(flow.delivery.id) : onPlan()}>
        <span>04 · 交付</span>
        <strong>{flow.delivery ? '成品已落盘' : '成品尚未落盘'}</strong>
        <ArrowRight aria-hidden="true" />
      </button>
    </section>
    <div ref={topology} className="monitor-topology"
      onPointerOver={(event) => setFocused((event.target as Element).closest<HTMLElement>('[data-flow-row]')?.dataset.flowRow)}
      onPointerLeave={() => setFocused(undefined)}>
      <MonitorConnections topology={topology} selected={selected} focused={focused} />
      <MonitorAgents agents={agents} coordinationCalls={coordinationCalls} selected={selected} now={now}
        onTimeline={(id) => {
          setTimelineAgent(id); setSelected(id);
          timeline.current?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
          timeline.current?.focus({ preventScroll: true });
        }} onOpen={openAgent} onTask={openTask} onCall={openCall} />
      <MonitorCoordinator run={run} tasks={tasks} calls={calls} coordinationCalls={coordinationCalls} onTask={openTask} onCall={openCall}
        onDelivery={(kind) => {
          const target = topology.current?.querySelector<HTMLElement>('[data-delivery-port="' + kind + '"]');
          target?.scrollIntoView({ block: 'nearest' });
          target?.focus({ preventScroll: true });
        }} />
      <MonitorDeliveries run={run} board={board} onNode={onNode} onEvents={onEvents} />
    </div>
    <div ref={timeline} tabIndex={-1} aria-label="成员调用追踪">
      <MonitorTimeline agents={agents} nodes={run.nodes} now={now} picked={picked?.id} focusAgent={timelineAgent}
        onFocusAgent={(id) => { setTimelineAgent(id); setSelected(id); }} onCall={openCall} onNode={onNode} />
    </div>
  </div>;
}
